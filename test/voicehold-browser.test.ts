import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { pcmToWav } from '../server/voice.ts';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The agent's voice never talks over a take, in the real panel (headless Chromium, a fake mic): what would be said
// while recording waits, then plays once the take is sent (after the thinking cue when the turn starts at once; there is
// no received cue) or cancelled, in order; a reply
// already playing when the take starts is cut and not played again (Repeat still says it). TTS and the transcript
// are faked. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-hold-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
let browser: Browser;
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
/** What happened in the page, in order: "cue:thinking", "tts:<text>". */
const log = (p: Page) => p.evaluate(() => (window as any).__log.slice() as string[]);
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
const recording = (p: Page) => until('recording', () => vs(p, "v.voice.state === 'rec' && v.voice.level.length > 0"));
const idle = (p: Page) => until('idle again', () => vs(p, "v.voice.state === 'idle'"), 15_000);

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-holdtest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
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
    w.__log = [];
    addEventListener('upa:cue', (e: any) => w.__log.push(`cue:${e.detail.cue}`));
    const f = window.fetch;
    window.fetch = (input: any, init?: any) => {
      if (String(input?.url ?? input).includes('/api/voice/tts')) w.__log.push(`tts:${JSON.parse(init?.body ?? '{}').text}`);
      return f(input, init);
    };
  });
  // Each line is 2 s of silence; the transcript is always the same.
  const wav = pcmToWav(Buffer.alloc(16000 * 2 * 2), 16000);
  await ctx.route('**/api/voice/tts', (r) => r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav }));
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: 'what is next' }) }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#input', { state: 'attached' });
  await page.mouse.click(5, 300); // a gesture: audio may start
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-holdtest-${PORT}`, 'kill-server']);
});

describe('the agent waits for the take', { skip, concurrency: false }, () => {
  test('said during a take: held, then played after the send (the turn doesn\'t start: after a short wait), in order', { timeout: 60_000 }, async () => {
    await page.evaluate(() => ((window as any).__log.length = 0));
    await page.click('#btn-talk');
    await recording(page);
    // Two lines from the agent while recording (an earlier turn's reply, a progress note).
    await vs(page, "(window.__first = v.speak('An earlier reply.'), window.__second = v.speak('A progress note.'), 0)");
    await sleep(1500);
    assert.deepEqual((await log(page)).filter((l) => l.startsWith('tts:')), [], 'nothing spoken while recording');
    assert.equal(await vs(page, 'v.heldCount()'), 2);
    assert.equal(await vs(page, "v.voice.state"), 'rec', 'still recording');
    await page.click('#btn-talk'); // send
    await until('both lines spoken', async () => (await log(page)).filter((l) => l.startsWith('tts:')).length === 2, 20_000);
    const l = await log(page);
    assert.ok(!l.some((x) => x.startsWith('cue:')), `no sound for the landing: ${l.join(' ')}`);
    assert.ok(l.indexOf('tts:An earlier reply.') < l.indexOf('tts:A progress note.'), 'in order');
    assert.equal(await page.evaluate(() => (window as any).__first), true, 'played to the end');
    assert.equal(await page.evaluate(() => (window as any).__second), true);
  });

  test('a cancelled take releases what was held too', { timeout: 60_000 }, async () => {
    await idle(page);
    await page.evaluate(() => ((window as any).__log.length = 0));
    await page.click('#btn-talk');
    await recording(page);
    await vs(page, "(v.speak('Held over a cancel.'), 0)");
    await sleep(800);
    assert.deepEqual(await log(page), []);
    await vs(page, 'v.stopListening(false)');
    await until('spoken after the cancel', async () => (await log(page)).includes('tts:Held over a cancel.'));
    assert.ok(!(await log(page)).includes('cue:received'), 'nothing was sent');
  });

  test('barge-in: a reply playing when the take starts is cut and not played again; Repeat says it', { timeout: 60_000 }, async () => {
    await idle(page);
    await until('quiet', async () => !(await vs(page, 'v.isSpeaking()')));
    await page.evaluate(() => ((window as any).__log.length = 0));
    await vs(page, "(window.__long = v.speak('A long reply.'), 0)");
    await until('speaking', () => vs(page, 'v.isSpeaking()'));
    await page.click('#btn-talk');
    await recording(page);
    assert.equal(await vs(page, 'v.isSpeaking()'), false, 'cut at once');
    assert.equal(await page.evaluate(() => (window as any).__long), false);
    assert.equal(await vs(page, 'v.heldCount()'), 0, 'not held for later');
    await page.click('#btn-talk');
    await idle(page);
    await sleep(1500);
    assert.equal((await log(page)).filter((l) => l === 'tts:A long reply.').length, 1, 'not played again by itself');
    await vs(page, 'v.repeatSpoken()');
    assert.equal((await log(page)).filter((l) => l === 'tts:A long reply.').length, 2, 'Repeat says it');
  });
});
