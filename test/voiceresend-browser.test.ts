import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// Item 65, the panel: a voice take is never lost when its send fails. The real panel and agent server, headless Chromium
// with a fake mic; the transcription (and, for one test, the chat post's answer) is faked. Checks that the take is on
// the device (IndexedDB) before it is uploaded; that a failed take shows Resend, which uploads the same audio again
// and sends it; that a resend of a take that did get through makes no second message (the take id); the one automatic
// resend when the network comes back; Save recording and Failed recordings after a second failure; and the cleanup.
// VF_SHOTS=<dir> also saves light and dark screenshots there. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const pwDir = path.join(process.env.HOME ?? '', '.cache', 'ms-playwright');
const newestPw = () => {
  try {
    const d = fs.readdirSync(pwDir).filter((x) => /^chromium-\d+$/.test(x)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const x of d) for (const sub of ['chrome-linux-arm64', 'chrome-linux64', 'chrome-linux']) if (fs.existsSync(path.join(pwDir, x, sub, 'chrome'))) return path.join(pwDir, x, sub, 'chrome');
  } catch {}
  return undefined;
};
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium', newestPw()].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const SHOTS = process.env.VF_SHOTS ?? '';
const HOME = tmpDir('upa-resend-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;

/** What /api/voice/transcribe does with a final pass: 'ok' answers `text`, 'abort' drops the connection, 'error' a 502. */
const asr = { mode: 'ok' as 'ok' | 'abort' | 'error', text: '', finals: [] as Buffer[], checkKept: null as null | (() => Promise<void>) };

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
const state = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
const kept = (p: Page) => p.evaluate(async () => (await import('/ui/voicekeep.js' as any)).keptTakes()) as Promise<any[]>;
const userTexts = async () => ((await (await fetch(`${BASE}/api/state`)).json()) as any).chat.filter((m: any) => m.role === 'user').map((m: any) => m.text) as string[];

/** Record a take of about `ms` and stop it (sent), the way Talk → Talk does. */
async function say(p: Page, ms = 1500) {
  await until('idle', async () => (await state(p)) === 'idle');
  await p.click('#btn-talk');
  await until('recording', () => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.level.length > 0));
  await sleep(ms);
  await p.evaluate(async () => void (await import('/ui/voice.js' as any)).stopListening(true));
}

async function onTranscribe(route: Route) {
  const r = route.request();
  // A live preview (while recording): answered, not counted.
  const recording = await page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'rec').catch(() => false);
  if (recording) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '' }) });
  asr.finals.push(r.postDataBuffer() ?? Buffer.alloc(0));
  if (asr.checkKept) await asr.checkKept();
  if (asr.mode === 'abort') return route.abort('connectionreset');
  if (asr.mode === 'error') return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'speech service error' }) });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: asr.text }) });
}

async function shot(name: string, el?: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await sleep(150);
    if (el) await page.locator(el).screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
    else await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
  }
  await page.evaluate(() => document.documentElement.removeAttribute('data-theme'));
}

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-resendtest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 900, height: 760 }, acceptDownloads: true });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.route('**/api/voice/transcribe', onTranscribe);
  await ctx.route('**/api/voice/tts', (r) => r.fulfill({ status: 503, body: '{}' }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#input', { state: 'attached' });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-resendtest-${PORT}`, 'kill-server']);
});

describe('voice takes are kept until sent (item 65)', { skip, concurrency: false }, () => {
  test('the take is on the device before it uploads; a failed upload shows Resend, which sends the same audio', { timeout: 90_000 }, async () => {
    asr.mode = 'abort';
    asr.finals = [];
    let keptAtUpload: any[] = [];
    let chunksAtUpload = 0;
    asr.checkKept = async () => {
      keptAtUpload = await kept(page);
      chunksAtUpload = await page.evaluate(async (id) => (await (await import('/ui/voicekeep.js' as any)).keptAudio(id))?.size ?? 0, keptAtUpload[0]?.id);
    };
    await say(page, 2200);
    await until('the failed take in the chat', () => page.$('.vf-failed .vf-resend'));
    asr.checkKept = null;

    // Kept, and all of it, while the upload was going.
    assert.equal(keptAtUpload.length, 1);
    assert.equal(keptAtUpload[0].status, 'sending');
    assert.match(keptAtUpload[0].id, /^take:/);
    assert.ok(chunksAtUpload > 0 && chunksAtUpload === asr.finals[0].length, `kept ${chunksAtUpload} bytes, uploaded ${asr.finals[0].length}`);
    const [k] = await kept(page);
    assert.equal(k.status, 'failed');
    assert.match(await page.locator('.vf-failed').innerText(), /not sent/);
    assert.equal(await page.$('.vf-failed .vf-save'), null, 'Save recording comes after a resend fails too');
    await shot('failed-message-resend', '#messages');

    // Resend: the very same audio goes up again, and the message is sent once.
    asr.mode = 'ok';
    asr.text = 'resent after a dropped upload';
    await page.click('.vf-failed .vf-resend');
    await until('sent', async () => (await userTexts()).includes('resent after a dropped upload'));
    assert.equal(asr.finals.length, 2);
    assert.ok(asr.finals[1].equals(asr.finals[0]), 'the resend uploads the same audio');
    await until('the bubble goes', async () => !(await page.$('.vf-failed')));
    assert.deepEqual(await kept(page), [], 'deleted from the device once sent');
  });

  test('a resend of a take that did get through makes no second message (the take id)', { timeout: 90_000 }, async () => {
    asr.mode = 'ok';
    asr.text = 'said once only';
    // The chat post reaches the server, but its answer is lost on the way back.
    let posts = 0;
    await page.route('**/api/chat', async (route) => {
      posts++;
      if (posts === 1) {
        await route.fetch(); // the server made the message
        return route.abort('connectionreset');
      }
      return route.continue();
    });
    await say(page);
    await until('the failed take, transcribed', async () => /transcribed, not sent/.test((await page.locator('.vf-failed').innerText().catch(() => '')) ?? ''));
    assert.deepEqual((await userTexts()).filter((t) => t === 'said once only'), ['said once only']);
    const finals = asr.finals.length;
    await page.click('.vf-failed .vf-resend');
    await until('the bubble goes', async () => !(await page.$('.vf-failed')));
    await page.unroute('**/api/chat');
    assert.equal(posts, 2);
    assert.equal(asr.finals.length, finals, 'the transcript was kept: no second upload');
    assert.deepEqual((await userTexts()).filter((t) => t === 'said once only'), ['said once only'], 'one message, not two');
    assert.deepEqual(await kept(page), []);
  });

  test('one automatic resend when the network comes back', { timeout: 90_000 }, async () => {
    asr.mode = 'abort';
    await say(page);
    await until('failed', () => page.$('.vf-failed .vf-resend'));
    asr.mode = 'ok';
    asr.text = 'sent by itself when back online';
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await until('sent by itself', async () => (await userTexts()).includes('sent by itself when back online'));
    await until('the bubble goes', async () => !(await page.$('.vf-failed')));
    assert.deepEqual(await kept(page), []);
  });

  test('a resend that fails too: Save recording, and the take waits in Failed recordings', { timeout: 90_000 }, async () => {
    asr.mode = 'error';
    await say(page);
    await until('failed', () => page.$('.vf-failed .vf-resend'));
    await page.click('.vf-failed .vf-resend');
    await until('Save recording', () => page.$('.vf-failed .vf-save'));
    const [k] = await kept(page);
    assert.equal(k.status, 'failed');
    assert.equal(k.tries, 2);
    // Plain words (0.4.9 R10b); the server's own kept as the detail.
    assert.equal(k.error, 'The speech server (speech-to-text on 127.0.0.1:1) couldn’t hear this recording. Your recording is saved: Resend to try again.');
    assert.match(k.detail, /speech service error/);
    await shot('failed-message-save', '#messages');

    const dl = page.waitForEvent('download');
    await page.click('.vf-failed .vf-save');
    const file = await dl;
    assert.match(file.suggestedFilename(), /^kriya-voice-\d{4}-\d\d-\d\d-\d{4}\.(webm|m4a|ogg|wav)$/);
    const saved = fs.readFileSync(await file.path());
    assert.ok(saved.length > 0 && saved.equals(asr.finals.at(-1)!), 'the saved file is the recording');

    // The voice menu → Failed recordings.
    await page.click('#btn-voice-opts');
    await page.click('.vo-failed');
    const dlg = await until('the list', () => page.$('dialog.vf-list[open]'));
    assert.equal((await dlg.$$('.vf-item')).length, 1);
    await shot('failed-recordings-list', 'dialog.vf-list');
    // Sent from the list later.
    asr.mode = 'ok';
    asr.text = 'sent later from the list';
    await page.click('dialog.vf-list .vf-resend');
    await until('sent from the list', async () => (await userTexts()).includes('sent later from the list'));
    await until('the list empties', () => page.$('dialog.vf-list .vf-empty'));
    await page.click('dialog.vf-list .set-head button');
    assert.deepEqual(await kept(page), []);
  });

  test('WAV uploads: the PCM is kept as it is recorded and resent as a WAV', { timeout: 90_000 }, async () => {
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).setUploadFormat('wav'));
    try {
      asr.mode = 'abort';
      await say(page, 2200);
      await until('failed', () => page.$('.vf-failed .vf-resend'));
      const [k] = await kept(page);
      assert.equal(k.mime, 'audio/wav');
      const up = asr.finals.at(-1)!;
      assert.equal(up.subarray(0, 4).toString(), 'RIFF');
      // Kept a second at a time as 16 kHz PCM: the same length as the upload, give or take a sample per second.
      assert.ok(Math.abs(k.size - (up.length - 44)) <= 2 * 8, `kept ${k.size} bytes of PCM, uploaded ${up.length - 44}`);
      asr.mode = 'ok';
      asr.text = 'a lossless take resent';
      await page.click('.vf-failed .vf-resend');
      await until('sent', async () => (await userTexts()).includes('a lossless take resent'));
      const again = asr.finals.at(-1)!;
      assert.equal(again.subarray(0, 4).toString(), 'RIFF');
      assert.equal(again.readUInt32LE(24), 16000);
      assert.equal(again.length, k.size + 44);
      await until('the bubble goes', async () => !(await page.$('.vf-failed')));
    } finally {
      await page.evaluate(async () => (await import('/ui/voice.js' as any)).setUploadFormat('compressed'));
    }
  });

  test('cleanup: older than 7 days goes; a take cut off mid-recording shows as failed', { timeout: 60_000 }, async () => {
    const r = await page.evaluate(async () => {
      const k = await import('/ui/voicekeep.js' as any);
      const day = 24 * 60 * 60_000;
      await k.keepStart('take:old0000001', { mime: 'audio/webm', label: 'Assistant', kind: 'assistant' });
      await k.keepChunk('take:old0000001', new Blob([new Uint8Array(100)]));
      await k.keepUpdate('take:old0000001', { status: 'failed', createdAt: Date.now() - 8 * day });
      await k.keepStart('take:new0000001', { mime: 'audio/webm' });
      await k.keepChunk('take:new0000001', new Blob([new Uint8Array(50)]));
      await k.keepUpdate('take:new0000001', { status: 'failed', createdAt: Date.now() - 6 * day });
      const swept = await k.keepSweep();
      const left = (await k.keptTakes()).map((x: any) => x.id);
      await k.keepDrop('take:new0000001');
      return { swept, left };
    });
    assert.deepEqual(r, { swept: 1, left: ['take:new0000001'] });

    // A take another page was recording when it went away: failed, with what it got.
    const cut = await page.evaluate(async () => {
      const k = await import('/ui/voicekeep.js' as any);
      await k.keepStart('take:cut0000001', { mime: 'audio/webm' });
      await k.keepChunk('take:cut0000001', new Blob([new Uint8Array(70)]));
      await k.keepUpdate('take:cut0000001', { updatedAt: 0 });
      const d = await new Promise<IDBDatabase>((res) => (indexedDB.open('kriya-voice-takes').onsuccess = (e: any) => res(e.target.result)));
      const tx = d.transaction('takes', 'readwrite');
      const st = tx.objectStore('takes');
      await new Promise((res) => (st.get('take:cut0000001').onsuccess = (e: any) => res(st.put({ ...e.target.result, updatedAt: Date.now() - 5 * 60_000 }))));
      await new Promise((res) => (tx.oncomplete = res));
      return null;
    });
    assert.equal(cut, null);
    // Not this page's take any more (as after a reload): its write chain is forgotten.
    await page.reload();
    await page.waitForSelector('#input', { state: 'attached' });
    const all = await kept(page);
    assert.equal(all.length, 1);
    assert.equal(all[0].status, 'failed');
    assert.equal(all[0].error, 'The recording was cut off');
    assert.equal(all[0].size, 70);
    await until('shown in the chat after a reload', () => page.$('.vf-failed[data-take="take:cut0000001"] .vf-resend'));
    await page.evaluate(async () => (await import('/ui/voicekeep.js' as any)).keepDrop('take:cut0000001'));
    await until('gone', async () => !(await page.$('.vf-failed')));
  });
});
