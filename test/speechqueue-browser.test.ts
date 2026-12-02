import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { pcmToWav } from '../server/voice.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Spoken lines never talk over each other on the web (headless Chromium; TTS faked with WAVs of silence): a line that
// comes while another plays waits for it, in order, and the one playing isn't cut; Stop silences the queue too; and two
// tabs of the panel take turns. Every <audio> that plays is timed, so overlaps are measured, not guessed.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-speechq-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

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
/** What each page played: [text, start ms, end ms], and the most <audio> elements that played at once. */
const spans = (p: Page) => p.evaluate(() => (window as any).__spans.slice() as [string, number, number][]);
const maxAtOnce = (p: Page) => p.evaluate(() => (window as any).__max as number);
const quiet = (p: Page) => until('quiet', async () => !(await vs(p, 'v.isSpeaking()')) && (await vs(p, 'v.queuedCount()')) === 0, 15_000);
function noOverlap(all: [string, number, number][]) {
  const s = [...all].sort((a, b) => a[1] - b[1]);
  for (let i = 1; i < s.length; i++) assert.ok(s[i][1] >= s[i - 1][2] - 5, `"${s[i][0]}" started before "${s[i - 1][0]}" ended: ${JSON.stringify(s)}`);
}

async function openPanel(p: Page) {
  p.on('pageerror', (e) => console.error('page error:', e.message));
  await p.goto(BASE);
  await p.waitForSelector('#input', { state: 'attached' });
  await p.mouse.click(5, 300);
}

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-sqtest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.addInitScript(() => {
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
  // "long" lines are 1.5 s, the others 0.4 s.
  const wav = (s: number) => pcmToWav(Buffer.alloc(Math.round(16000 * s) * 2), 16000);
  await ctx.route('**/api/voice/tts', (r) => {
    const text = JSON.parse(r.request().postData() ?? '{}').text as string;
    return r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav(/long/i.test(text) ? 1.5 : 0.4) });
  });
  page = await ctx.newPage();
  await openPanel(page);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-sqtest-${PORT}`, 'kill-server']);
});

describe('spoken lines take turns', { skip, concurrency: false }, () => {
  test('a line that comes while another plays waits for it (in order; the first isn\'t cut)', { timeout: 60_000 }, async () => {
    await page.evaluate(() => (((window as any).__spans.length = 0), ((window as any).__max = 0)));
    await vs(page, "(window.__a = v.speak('A long update from the desk.'), 0)");
    // Its audio is playing (not only being fetched, which isSpeaking() already counts): a fixed sleep after
    // isSpeaking() let a loaded machine reach the next step before or after the line had really started.
    await until('A playing', () => page.evaluate(() => (window as any).__max >= 1));
    // The hands-free reply and an "Approval needed" while the update plays.
    // Queued and counted in one step in the page, with A's state at that moment: "both wait" holds only while A plays
    // (1.5 s), and on a busy machine a second round trip could come after A ended and B began (queuedCount 1).
    const [queued, aPlaying] = await vs(page, "(window.__b = v.speak('The reply.'), window.__c = v.speak('Approval needed: Publish.'), [v.queuedCount(), window.__spans.length === 0])");
    if (aPlaying) assert.equal(queued, 2, 'both wait');
    await quiet(page);
    assert.deepEqual(await page.evaluate(() => Promise.all([(window as any).__a, (window as any).__b, (window as any).__c])), [true, true, true], 'all three played to the end');
    const s = await spans(page);
    assert.deepEqual(s.map((x) => x[0]), ['A long update from the desk.', 'The reply.', 'Approval needed: Publish.']);
    noOverlap(s);
    assert.equal(await maxAtOnce(page), 1, 'never two at once');
  });

  test('Stop silences the line and what waited behind it', { timeout: 60_000 }, async () => {
    await page.evaluate(() => (((window as any).__spans.length = 0), ((window as any).__max = 0)));
    await vs(page, "(window.__a = v.speak('Another long one.'), window.__b = v.speak('Queued behind it.'), 0)");
    await until('A playing', () => page.evaluate(() => (window as any).__max >= 1));
    await vs(page, 'v.stopSpeaking()');
    assert.deepEqual(await page.evaluate(() => Promise.all([(window as any).__a, (window as any).__b])), [false, false]);
    await sleep(800);
    assert.deepEqual((await spans(page)).map((x) => x[0]), ['Another long one.'], 'the queued line never played');
    assert.equal(await vs(page, 'v.queuedCount()'), 0);
  });

  test('two tabs of the panel: the second waits until the first has finished', { timeout: 60_000 }, async () => {
    const page2 = await ctx.newPage();
    await openPanel(page2);
    for (const p of [page, page2]) await p.evaluate(() => (((window as any).__spans.length = 0), ((window as any).__max = 0)));
    await vs(page, "(window.__a = v.speak('Tab one says a long thing.'), 0)");
    await until('tab one speaking', () => vs(page, 'v.isSpeaking()'));
    await sleep(300);
    await vs(page2, "(window.__b = v.speak('Tab two waits.'), 0)");
    await sleep(300);
    const twoSpeaking = await vs(page2, 'v.isSpeaking()');
    const checkedAt = Date.now();
    assert.equal(await page2.evaluate(() => (window as any).__b instanceof Promise), true);
    await quiet(page);
    await quiet(page2);
    // "Tab two holds its line" means something only while tab one still plays: the check was made then unless the
    // machine was so slow that tab one's 1.5 s had already ended (its span says when), and then tab two may speak;
    // the order is still checked below (noOverlap).
    const oneEnded = (await spans(page))[0]?.[2] ?? 0;
    if (oneEnded > checkedAt) assert.equal(twoSpeaking, false, 'tab two holds its line while tab one plays');
    assert.equal(await page2.evaluate(() => (window as any).__b), true, 'then played');
    noOverlap([...(await spans(page)), ...(await spans(page2))]);
    await page2.close();
  });
});
