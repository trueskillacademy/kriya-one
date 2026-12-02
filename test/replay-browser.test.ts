import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { pcmToWav } from '../server/voice.ts';
import { agentPorts, freePort, panelToken, tmpDir } from './harness.ts';

// Play again: in the chat, every assistant message with a spoken part (a SAY line, a progress note) has a speaker
// button; one press says that part again through the speech queue (after the line playing, never over it), the button
// pressed meanwhile, and a second press stops it. Messages without a spoken part have none, also after a reload (the
// history). Headless Chromium, the stub master for real turns, TTS faked with WAVs of silence and every <audio> that
// plays timed, so overlaps are measured. Screenshots (desktop and phone, light and dark) to $SCREENSHOT_DIR, else a
// temp folder. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-replay-');
const SHOTS = process.env.SCREENSHOT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'upa-replay-shots-'));
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-rptest-${PORT}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const said: string[] = []; // every TTS request, in order

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
const spans = (p: Page) => p.evaluate(() => (window as any).__spans.slice() as [string, number, number][]);
const quiet = (p: Page) => until('quiet', async () => !(await vs(p, 'v.isSpeaking()')) && (await vs(p, 'v.queuedCount()')) === 0, 15_000);
function noOverlap(all: [string, number, number][]) {
  const s = [...all].sort((a, b) => a[1] - b[1]);
  for (let i = 1; i < s.length; i++) assert.ok(s[i][1] >= s[i - 1][2] - 5, `"${s[i][0]}" started before "${s[i - 1][0]}" ended: ${JSON.stringify(s)}`);
}
const chat = async () => ((await (await fetch(`${BASE}/api/state`)).json()) as any).chat as any[];
// As the panel posts it (its token: spoken messages count only from the panel, server/panelauth.ts).
const post = async (text: string, voice: boolean) => fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-upa-panel': await panelToken(BASE) }, body: JSON.stringify({ text, voice }) });

/** A context with timed <audio> and the fake TTS (lines with "long" in them play 2.5 s, the rest 1.2 s). */
async function newContext(o: { width: number; height: number; dark?: boolean; phone?: boolean }) {
  const c = await browser.newContext({ viewport: { width: o.width, height: o.height }, colorScheme: o.dark ? 'dark' : 'light', ...(o.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  await c.addInitScript(() => {
    const w = window as any;
    w.__spans = [];
    w.__max = 0;
    let now = 0;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement & { __on?: boolean; __t0?: number; __text?: string }) {
      const el = this;
      const end = () => {
        if (!el.__on) return;
        el.__on = false;
        now--;
        w.__spans.push([el.__text, el.__t0, Date.now()]);
      };
      el.addEventListener('ended', end);
      el.addEventListener('pause', end);
      el.__text = w.__lastTts;
      const p = play.call(this);
      p.then(() => {
        if (el.__on) return;
        el.__on = true;
        el.__t0 = Date.now();
        w.__max = Math.max(w.__max, ++now);
      }).catch(() => {});
      return p;
    };
    const f = window.fetch;
    window.fetch = (input: any, init?: any) => {
      if (String(input?.url ?? input).includes('/api/voice/tts')) w.__lastTts = JSON.parse(init?.body ?? '{}').text;
      return f(input, init);
    };
  });
  const wav = (s: number) => pcmToWav(Buffer.alloc(Math.round(16000 * s) * 2), 16000);
  await c.route('**/api/voice/tts', (r) => {
    const text = JSON.parse(r.request().postData() ?? '{}').text as string;
    said.push(text);
    return r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav(/long/i.test(text) ? 2.5 : 1.2) });
  });
  return c;
}

async function openPanel(p: Page) {
  p.on('pageerror', (e) => console.error('page error:', e.message));
  await p.goto(BASE);
  await p.waitForSelector('#messages .msg.assistant', { state: 'attached' });
  await p.mouse.click(5, 300); // a gesture: audio may start
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_PASSWORD: '', UPA_TMUX_SOCKET: SOCKET, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  // The history: a spoken question (its reply has a SAY line), then a typed one (its reply has none). Each turn also
  // posts a progress note. Sent from here, with no tab's name, so no panel reads them aloud by itself.
  assert.equal((await post('what is on my calendar', true)).status, 200);
  await until('the spoken reply', async () => (await chat()).some((m) => m.meta?.say));
  assert.equal((await post('show me the details', false)).status, 200);
  await until('the typed reply', async () => (await chat()).filter((m) => m.role === 'assistant' && !m.meta?.progress).length === 2);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
  ctx = await newContext({ width: 1280, height: 860 });
  page = await ctx.newPage();
  await openPanel(page);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  if (!process.env.SCREENSHOT_DIR) console.log(`replay screenshots: ${SHOTS}`);
});

describe('Play again on spoken chat messages', { skip, concurrency: false }, () => {
  test('a button on spoken messages only (SAY replies, progress notes), also in the history', { timeout: 30_000 }, async () => {
    const msgs = await chat();
    const spoken = msgs.find((m) => m.meta?.say)!;
    assert.equal(spoken.meta.say, 'You said: what is on my calendar');
    // From the history (the page loaded after these were said).
    const byId = (id: string) => page.locator(`#messages .msg[data-id="${id}"] button.replay`);
    assert.equal(await byId(spoken.id).count(), 1, 'the spoken reply');
    for (const m of msgs) {
      const want = m.role === 'assistant' && (!!m.meta?.say || !!m.meta?.progress) ? 1 : 0;
      assert.equal(await byId(m.id).count(), want, `${m.role} "${m.text.slice(0, 40)}"`);
    }
    const b = byId(spoken.id);
    assert.equal(await b.getAttribute('aria-label'), 'Play again');
    assert.equal(await b.getAttribute('aria-pressed'), 'false');
    assert.equal(await b.getAttribute('type'), 'button');
    // A plain reply (no SAY line) has none.
    const plain = msgs.find((m) => m.role === 'assistant' && !m.meta?.say && !m.meta?.progress)!;
    assert.equal(await page.locator(`#messages .msg[data-id="${plain.id}"] button`).count(), 0);
    // A reply that arrives live gets one too.
    await post('and tomorrow', true);
    const live = await until('the live reply', async () => (await chat()).find((m) => m.meta?.say === 'You said: and tomorrow'));
    await until('its button', async () => (await byId(live.id).count()) === 1);
  });

  test('one press plays it once, through the queue: after the line already playing, never over it', { timeout: 60_000 }, async () => {
    await quiet(page);
    await page.evaluate(() => (((window as any).__spans.length = 0), ((window as any).__max = 0)));
    said.length = 0;
    await vs(page, "(window.__first = v.speak('A long line that is already playing.'), 0)");
    await until('speaking', () => vs(page, 'v.isSpeaking()'));
    const spoken = (await chat()).find((m) => m.meta?.say === 'You said: what is on my calendar')!;
    const b = page.locator(`#messages .msg[data-id="${spoken.id}"] button.replay`);
    await b.click();
    assert.equal(await b.getAttribute('aria-pressed'), 'true', 'pressed while it waits');
    assert.equal(await b.getAttribute('title'), 'Stop');
    assert.equal(await vs(page, 'v.queuedCount()'), 1, 'queued behind the line playing');
    assert.deepEqual(said, ['A long line that is already playing.'], 'not fetched while it waits');
    await quiet(page);
    await until('the button back', async () => (await b.getAttribute('aria-pressed')) === 'false');
    assert.deepEqual(said, ['A long line that is already playing.', 'You said: what is on my calendar'], 'one TTS request for the replay, after the first');
    const s = await spans(page);
    assert.deepEqual(s.map((x) => x[0]), ['A long line that is already playing.', 'You said: what is on my calendar']);
    noOverlap(s);
    assert.equal(await page.evaluate(() => (window as any).__max), 1, 'never two at once');
    assert.equal(await page.evaluate(() => (window as any).__first), true, 'the first line was not cut');
  });

  test('a second press stops it (playing, or still waiting), and only it', { timeout: 60_000 }, async () => {
    await quiet(page);
    said.length = 0;
    const note = (await chat()).find((m) => m.meta?.progress)!;
    const b = page.locator(`#messages .msg[data-id="${note.id}"] button.replay`);
    // Playing: the second press silences it.
    await b.click();
    await until('playing', () => vs(page, 'v.isSpeaking()'));
    assert.deepEqual(said, ['Looking into it.'], 'a progress note says its gist');
    assert.equal(await b.getAttribute('aria-pressed'), 'true');
    await b.click();
    await until('stopped', async () => !(await vs(page, 'v.isSpeaking()')) && (await b.getAttribute('aria-pressed')) === 'false', 3000);
    assert.match((await b.getAttribute('title')) ?? '', /Play again/);
    // Waiting behind another line: the press takes back only the replay; the line playing goes on to the end.
    said.length = 0;
    await page.evaluate(() => ((window as any).__spans.length = 0));
    await vs(page, "(window.__keep = v.speak('Another long line, not to be cut.'), 0)");
    await until('speaking', () => vs(page, 'v.isSpeaking()'));
    await b.click();
    assert.equal(await vs(page, 'v.queuedCount()'), 1);
    await b.click();
    assert.equal(await vs(page, 'v.queuedCount()'), 0, 'taken out of the queue');
    assert.equal(await b.getAttribute('aria-pressed'), 'false');
    assert.equal(await vs(page, 'v.isSpeaking()'), true, 'the line playing goes on');
    await quiet(page);
    assert.equal(await page.evaluate(() => (window as any).__keep), true);
    assert.deepEqual(said, ['Another long line, not to be cut.'], 'the replay never played');
  });

  test('screenshots: desktop and phone, light and dark', { timeout: 90_000 }, async () => {
    for (const dark of [false, true]) {
      for (const phone of [false, true]) {
        const c = await newContext(phone ? { width: 390, height: 844, dark, phone } : { width: 1280, height: 860, dark });
        const p = await c.newPage();
        await openPanel(p);
        if (phone) await p.locator('#messages').evaluate((el) => (el.scrollTop = el.scrollHeight));
        // One of them pressed (playing a long line), so both looks are in the picture.
        const spoken = (await chat()).find((m) => m.meta?.say === 'You said: what is on my calendar')!;
        await vs(p, "(v.speak('A long line so the replay waits.'), 0)");
        await p.locator(`#messages .msg[data-id="${spoken.id}"] button.replay`).click();
        await sleep(300);
        const name = `replay-button-${phone ? 'phone-' : ''}${dark ? 'dark' : 'light'}.png`;
        await p.screenshot({ path: path.join(SHOTS, name) });
        assert.ok(fs.statSync(path.join(SHOTS, name)).size > 1000, name);
        await vs(p, 'v.stopSpeaking()');
        await c.close();
      }
    }
  });
});
