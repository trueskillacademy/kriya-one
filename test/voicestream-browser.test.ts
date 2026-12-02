import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { pcmToWav, ttsParts } from '../server/voice.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Low-latency spoken replies (B1), in the real panel (headless Chromium, a fake mic, the stub master, TTS faked with
// WAVs of silence): a spoken question's SAY line starts playing before the turn ends (the stub's turn ends
// UPA_STUB_TAIL_MS after its "transcript" has the reply, like the real master's Stop hook and catch-up), its first
// part is the first clause, it is spoken once (not again when the chat message comes), the parts play back to back,
// and Stop (barge-in) drops the parts still to come. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-vstream-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
// The stub's turn ends this long after its reply is "in the transcript": long enough that the turn's cues and its
// progress note (which the panel plays first, as it should) are over well before; the real master's tail is ~1 s.
const TAIL_MS = 4000;
const SAID = 'please move the meeting with the whole design team to Thursday afternoon, and tell everyone why it moved';

let server: ChildProcess;
let browser: Browser;
let page: Page;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
/** In-page timeline: ['tts', text, t], ['play', t], ['end', t], ['reply', t] (the chat message with the SAY line). */
const events = (p: Page) => p.evaluate(() => (window as any).__ev.slice() as [string, ...any[]][]);

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_STUB_MASTER: '1', UPA_STUB_DELAY_MS: '50', UPA_STUB_TAIL_MS: String(TAIL_MS), UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-vstream-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(() => {
    const w = window as any;
    w.__ev = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      const p = play.call(this);
      p.then(() => w.__ev.push(['play', performance.now()])).catch(() => {});
      this.addEventListener('ended', () => w.__ev.push(['end', performance.now()]), { once: true });
      return p;
    };
    const f = window.fetch;
    window.fetch = (input: any, init?: any) => {
      if (String(input?.url ?? input).includes('/api/voice/tts')) {
        const b = JSON.parse(init?.body ?? '{}');
        w.__ev.push(['tts', b.text, b.part ?? 0, performance.now()]);
      }
      return f(input, init);
    };
    const ES = window.EventSource;
    (window as any).EventSource = class extends ES {
      constructor(u: string | URL, o?: EventSourceInit) {
        super(u, o);
        this.addEventListener('message', (e) => {
          const t = JSON.parse((e as MessageEvent).data)?.type;
          if (t === 'say.early' || t === 'chat') w.__ev.push(['sse', t, performance.now()]);
        });
      }
    };
    new MutationObserver(() => {
      const n = [...document.querySelectorAll('#messages .msg.assistant')].filter((m) => /spoken reply/.test(m.textContent ?? '')).length;
      if (n > (w.__replies ?? 0)) w.__ev.push(['reply', performance.now()]);
      w.__replies = n;
    }).observe(document, { childList: true, subtree: true });
  });
  // Each part: 1.2 s of silence (the stub's progress note 0.3 s); the server's parts (ttsParts) decide how many.
  const silence = (s: number) => pcmToWav(Buffer.alloc(Math.round(16000 * s) * 2), 16000);
  await ctx.route('**/api/voice/tts', (r) => {
    const b = JSON.parse(r.request().postData() ?? '{}');
    return r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': String(ttsParts(b.text).length) }, body: silence(/^Looking into it/.test(b.text) ? 0.3 : 1.2) });
  });
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: SAID }) }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#input', { state: 'attached' });
  await page.mouse.click(5, 300);
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-vstream-${PORT}`, 'kill-server']);
});

async function ask() {
  await page.evaluate(() => ((window as any).__ev.length = 0));
  await page.click('#btn-talk');
  await until('recording', () => vs(page, "v.voice.state === 'rec' && v.voice.level.length > 0"));
  await sleep(600);
  await page.click('#btn-talk'); // send
}

describe('spoken replies start before the turn ends', { skip, concurrency: false }, () => {
  test('the SAY line plays before the chat message comes, from its first clause, once, back to back', { timeout: 60_000 }, async () => {
    await ask();
    await until('the reply in the chat', async () => (await events(page)).some((e) => e[0] === 'reply'));
    await until('quiet', async () => !(await vs(page, 'v.isSpeaking()')) && (await events(page)).filter((e) => e[0] === 'end').length >= 3, 20_000);
    const ev = await events(page);
    const say = `You said: ${SAID}`;
    const parts = ttsParts(say);
    assert.ok(parts.length >= 2 && parts[0]!.length <= 112, `the first part is a clause: ${JSON.stringify(parts)}`);
    // (The stub's progress note, "Looking into it.", is spoken first, as it should be.)
    if (process.env.DEBUG) console.log(JSON.stringify(ev));
    const tts = ev.filter((e) => e[0] === 'tts' && e[1] === say);
    assert.deepEqual(tts.map((e) => [e[1], e[2]]), parts.map((_, i) => [say, i]), 'each part asked once: not spoken again for the chat message');
    const from = ev.indexOf(tts[0]!);
    const mine = ev.slice(from);
    const firstPlay = mine.find((e) => e[0] === 'play')![1] as number;
    const reply = ev.find((e) => e[0] === 'reply')![1] as number;
    assert.ok(firstPlay < reply - TAIL_MS / 2, `the first audio (${firstPlay.toFixed(0)}) came ${(reply - firstPlay).toFixed(0)} ms before the chat message (${reply.toFixed(0)})`);
    console.log(`first audio of the SAY line ${(reply - firstPlay).toFixed(0)} ms before the reply reached the chat (turn tail ${TAIL_MS} ms)`);
    // Back to back: each part starts the moment the one before ends.
    const plays = mine.filter((e) => e[0] === 'play').map((e) => e[1] as number);
    const ends = mine.filter((e) => e[0] === 'end').map((e) => e[1] as number);
    assert.equal(plays.length, parts.length);
    for (let i = 1; i < plays.length; i++) {
      const before = Math.max(...ends.filter((t) => t <= plays[i]!));
      assert.ok(plays[i]! - before < 60, `gap before part ${i}: ${(plays[i]! - before).toFixed(0)} ms`);
    }
  });

  test('Stop (barge-in) while the first part plays: the parts still to come are dropped', { timeout: 60_000 }, async () => {
    await until('idle', () => vs(page, "v.voice.state === 'idle' && !v.isSpeaking()"));
    await ask();
    // The SAY line's first part playing (after the progress note):
    await until('the SAY line playing', async () => {
      const ev = await events(page);
      const i = ev.findIndex((e) => e[0] === 'tts' && /^You said/.test(e[1]));
      return i >= 0 && ev.slice(i).some((e) => e[0] === 'play');
    });
    await vs(page, 'v.stopSpeaking()');
    const at = (await events(page)).length;
    await sleep(TAIL_MS + 1000); // the chat message comes meanwhile: not read again
    const after = (await events(page)).slice(at);
    assert.deepEqual(after.filter((e) => e[0] === 'play'), [], `nothing played after Stop: ${JSON.stringify(after)}`);
    assert.ok(after.some((e) => e[0] === 'reply'), 'the chat message came meanwhile');
    assert.equal(await vs(page, 'v.isSpeaking()'), false);
    assert.equal(await vs(page, 'v.queuedCount()'), 0);
  });
});
