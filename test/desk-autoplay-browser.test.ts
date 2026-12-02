import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { seedMaster, unaskedTurns } from './unasked.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// "Auto-play spoken updates" (docs/voice-session.md): on the UPA Desk (window.UPADesk stubbed as the shell's preload
// exposes it) background updates are read aloud as they arrive, in focus or not, a chime before each; never over a take
// (they play after it, and what a take interrupted goes on); not while desk.pause holds (desk.resume plays them). Off
// by default in a plain browser, where the setting turns it on. Updates come from real turns (a handoff answered by
// the stub master after a zero conversation window); TTS is faked in the browser. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-deskauto-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'deskauto-test-token';

let server: ChildProcess;
let browser: Browser;
let wavSeconds = 0.3;
const said: string[] = [];
const acks: { ids: string[]; played: boolean }[] = [];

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

function wav(seconds: number) {
  const rate = 8000;
  const data = Math.round(rate * seconds) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(data, 40);
  return b;
}

const pending = async () => ((await (await fetch(`${BASE}/api/voice/updates`)).json()) as any).updates as any[];
let seq = 0;
const unasked = unaskedTurns(BASE, TOKEN);
async function newUpdate(): Promise<string> {
  const before = new Set((await pending()).map((u) => u.id));
  await unasked(`news ${++seq}`);
  return (await until('the update', async () => (await pending()).find((u) => !before.has(u.id))))!.id;
}
const clearAll = () => fetch(`${BASE}/api/voice/updates/ack`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"all":true}' });
const agent = (verb: string, args: unknown) => fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) }).then((r) => r.json() as Promise<any>);
const pillText = (p: Page) => p.locator('#updates-pill').innerText().then((t) => t.trim());
const chimes = (p: Page) => p.evaluate(() => (window as any).__chimes as number);
const voiceState = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);

/** A panel in its own context, hidden and out of focus (so only the auto-play mode can play), as the desk or not. */
async function openPanel(desk: boolean, blockAudio = false): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(([desk, blockAudio]) => {
    const w = window as any;
    w.__chimes = 0;
    Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'hidden' });
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => true });
    Document.prototype.hasFocus = () => false;
    addEventListener('upa:chime', () => w.__chimes++);
    // The order of chimes and TTS requests, to see a chime before each update.
    w.__order = [];
    addEventListener('upa:chime', () => w.__order.push('chime'));
    // A browser that blocks audio before a gesture (headless Chromium doesn't), with the setting already on.
    if (blockAudio) {
      // (navigator.userActivation is already set in a Playwright page: the gesture is tracked here.)
      let gesture = false;
      for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => (gesture = true), true);
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        return gesture ? play.call(this) : Promise.reject(new DOMException('no gesture yet', 'NotAllowedError'));
      };
      localStorage.setItem('upa.autoPlayUpdates', '1');
    }
    if (desk) w.UPADesk = { isDesk: () => true, version: () => 'test', onAction: () => () => {}, run: async (action: string) => ({ ok: true, result: { action } }) };
  }, [desk, blockAudio] as const);
  await ctx.route('**/api/voice/tts', async (r) => {
    said.push(JSON.parse(r.request().postData() ?? '{}').text);
    await r.request().frame().evaluate(() => (window as any).__order.push('tts')).catch(() => {});
    return r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1', 'x-tts-part': '0' }, body: wav(wavSeconds) });
  });
  await ctx.route('**/api/voice/updates/ack', (r) => {
    acks.push(JSON.parse(r.request().postData() ?? '{}'));
    return r.continue();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#composer, #input', { state: 'attached' });
  await sleep(300);
  return { ctx, page };
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-datest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none', UPA_VOICE_REPLY_WINDOW_S: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  // As the desk's Electron shell: audio may start without a gesture.
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-datest-${PORT}`, 'kill-server']);
});

describe('auto-play spoken updates', { skip, concurrency: false }, () => {
  describe('on the UPA Desk', { concurrency: false }, () => {
    let desk: { ctx: BrowserContext; page: Page };
    before(async () => {
      if (!skip) desk = await openPanel(true);
    });
    after(() => desk?.ctx.close());

    test('on by default: updates play as they arrive, out of focus, in order, a chime before each', { timeout: 30_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = desk;
      await page.locator('#btn-voice-opts').click();
      assert.equal(await page.locator('.vo-menu .vo-autoplay').getAttribute('aria-checked'), 'true');
      assert.match(await page.locator('.vo-menu .vo-autoplay').innerText(), /Auto-play spoken updates/);
      await page.keyboard.press('Escape');
      await page.locator('.vo-menu').waitFor({ state: 'detached' });
      const c0 = await chimes(page);
      await page.evaluate(() => ((window as any).__order = []));
      // Two at once: the second waits for the first.
      wavSeconds = 1;
      const a = await newUpdate();
      const b = await newUpdate();
      await until('both acked', () => acks.length === 2, 15_000);
      assert.deepEqual(acks.map((x) => x.ids), [[a], [b]]);
      assert.ok(acks.every((x) => x.played));
      assert.equal(said.length, 2);
      assert.equal((await chimes(page)) - c0, 2);
      assert.deepEqual(await page.evaluate(() => (window as any).__order), ['chime', 'tts', 'chime', 'tts']);
      assert.deepEqual(await pending(), []);
      wavSeconds = 0.3;
    });

    test('during a take it waits, then plays after the take', { timeout: 30_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = desk;
      await page.locator('#btn-talk').click();
      await until('listening', async () => (await voiceState(page)) === 'rec');
      const id = await newUpdate();
      await sleep(2500);
      assert.equal(said.length, 0, 'not over the take');
      assert.equal((await pending()).length, 1);
      await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
      await until('spoken after the take', () => said.length === 1);
      await until('acked', () => acks.find((x) => x.ids.includes(id) && x.played));
    });

    test('a talk press interrupts; after the turn the unplayed ones go on, and the heard one is not replayed', { timeout: 40_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = desk;
      // Three waiting (paused while they come in), then resumed: the first plays in full, the talk press stops the second.
      await agent('desk', { action: 'desk.pause' });
      const ids = [await newUpdate(), await newUpdate(), await newUpdate()];
      await page.locator('#btn-speak').click(); // the speaker on again by hand, still paused: nothing plays
      await sleep(2000);
      assert.equal(said.length, 0);
      wavSeconds = 2.5;
      await page.route('**/api/voice/tts', async (r) => {
        // From the second update on, long audio, so the talk press lands in it.
        said.push(JSON.parse(r.request().postData() ?? '{}').text);
        return r.fulfill({ status: 200, contentType: 'audio/wav', body: wav(said.length === 1 ? 0.3 : wavSeconds) });
      });
      await agent('desk', { action: 'desk.resume' });
      await until('the first acked', () => acks.length === 1);
      assert.deepEqual(acks[0].ids, [ids[0]]);
      await until('the second playing', () => said.length === 2);
      await sleep(500);
      await page.locator('#btn-talk').click();
      await until('listening', async () => (await voiceState(page)) === 'rec');
      await sleep(1500);
      assert.equal(said.length, 2, 'the third was not started');
      assert.equal(acks.length, 1);
      assert.equal((await pending()).length, 2);
      wavSeconds = 0.3;
      await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));
      await until('the rest acked', () => acks.length === 3, 15_000);
      assert.deepEqual(acks.map((x) => x.ids), [[ids[0]], [ids[1]], [ids[2]]]);
      assert.equal(said.length, 4, 'the first once, the interrupted second again, the third');
      await page.unroute('**/api/voice/tts');
    });

    test('paused (desk.pause): nothing plays; desk.resume plays what waited', { timeout: 30_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = desk;
      assert.equal((await agent('desk', { action: 'desk.pause' })).ok, true);
      await until('voice off', async () => (await page.getAttribute('#btn-speak', 'aria-pressed')) === 'false');
      const id = await newUpdate();
      await until('the pill', async () => (await pillText(page)) === '1 update');
      await sleep(2500);
      assert.equal(said.length, 0);
      assert.equal((await agent('desk', { action: 'desk.resume' })).ok, true);
      await until('spoken after resume', () => said.length === 1);
      await until('acked', () => acks.find((x) => x.ids.includes(id) && x.played));
    });

    test('the setting off on the desk: nothing plays by itself (out of focus), remembered', { timeout: 30_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = desk;
      await page.locator('#btn-voice-opts').click();
      await page.locator('.vo-menu .vo-autoplay').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('upa.autoPlayUpdates')), '0');
      await newUpdate();
      await until('the pill', async () => (await pillText(page)) === '1 update');
      await sleep(2500);
      assert.equal(said.length, 0);
      await page.reload();
      await page.waitForSelector('#composer, #input', { state: 'attached' });
      await page.locator('#btn-voice-opts').click();
      assert.equal(await page.locator('.vo-menu .vo-autoplay').getAttribute('aria-checked'), 'false');
      await page.locator('.vo-menu .vo-autoplay').click();
      await until('spoken once on again', () => said.length === 1);
      await until('acked', () => acks.length === 1);
    });
  });

  describe('in a plain browser', { concurrency: false }, () => {
    let plain: { ctx: BrowserContext; page: Page };
    before(async () => {
      if (skip) return;
      await clearAll();
      plain = await openPanel(false);
    });
    after(() => plain?.ctx.close());

    test('off by default: out of focus, updates wait in the pill', { timeout: 30_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = plain;
      await page.locator('#btn-voice-opts').click();
      assert.equal(await page.locator('.vo-menu .vo-autoplay').getAttribute('aria-checked'), 'false');
      await page.keyboard.press('Escape');
      await page.locator('.vo-menu').waitFor({ state: 'detached' });
      await newUpdate();
      await until('the pill', async () => (await pillText(page)) === '1 update');
      await sleep(2500);
      assert.equal(said.length, 0);
      assert.equal(await chimes(page), 0);
    });

    test('the toggle on: the waiting one plays at once, and new ones as they arrive; remembered', { timeout: 30_000 }, async () => {
      said.length = acks.length = 0;
      const { page } = plain;
      await page.locator('#btn-voice-opts').click();
      await page.locator('.vo-menu .vo-autoplay').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('upa.autoPlayUpdates')), '1');
      await until('the waiting one spoken', () => said.length === 1);
      await until('acked', () => acks.length === 1);
      const id = await newUpdate();
      await until('the new one spoken', () => said.length === 2);
      await until('acked', () => acks.find((x) => x.ids.includes(id)));
      await page.locator('#updates-pill').waitFor({ state: 'hidden' });
    });
  });

  describe('where the browser blocks autoplay', { concurrency: false }, () => {
    test('nothing is acked, a toast says to tap; the first tap plays the waiting update', { timeout: 30_000 }, async () => {
      await clearAll();
      said.length = acks.length = 0;
      const { ctx, page } = await openPanel(false, true);
      try {
        const id = await newUpdate();
        await until('the toast', async () => /plays audio only after a tap/.test(await page.locator('#toast').innerText()));
        assert.equal(acks.length, 0);
        assert.equal((await pending()).length, 1);
        // No retry loop meanwhile: one attempt only.
        await sleep(2500);
        assert.equal(said.length, 1);
        await page.mouse.click(5, 400);
        await until('acked after the tap', () => acks.find((x) => x.ids.includes(id) && x.played));
        assert.equal(said.length, 2);
      } finally {
        await ctx.close();
      }
    });
  });
});
