import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// HANDSFREE-PREROLL1 (0.5.8): in hands-free, what was said just before the VAD started the take (the pre-roll) reaches
// the speech recogniser on BOTH upload formats: WAV (lossless) and compressed (the default; MediaRecorder Opus).
// The real panel and agent server in headless Chromium; the mic is a synthetic stream (a WebAudio tone the test
// switches on and off): a 250 ms burst (the short first word), a 150 ms gap, then sustained "speech". The uploaded
// audio is decoded in the page and must start before the burst, with the burst whole. Skips when there is no Chromium.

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
const HOME = tmpDir('upa-preroll-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const finals: { type: string; body: Buffer; kept: Buffer; keptType: string }[] = [];
const previews: { type: string; body: Buffer }[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

let crash = false; // the next whole take meets an engine that crashed
async function onTranscribe(route: Route) {
  const r = route.request();
  const recording = await page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'rec').catch(() => false);
  const type = r.headers()['content-type'] ?? '';
  const body = r.postDataBuffer() ?? Buffer.alloc(0);
  if (recording) previews.push({ type, body });
  else {
    // The copy kept on the device for Resend (item 65), as it is while the take uploads.
    const k = await page.evaluate(async () => {
      const kk = await import('/ui/voicekeep.js' as any);
      const t = (await kk.keptTakes()).at(-1);
      const b: Blob | null = t ? await kk.keptAudio(t.id) : null;
      if (!b) return { b64: '', type: '' };
      const u = new Uint8Array(await b.arrayBuffer());
      let s = '';
      for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
      return { b64: btoa(s), type: b.type };
    });
    finals.push({ type, body, kept: Buffer.from(k.b64, 'base64'), keptType: k.type });
  }
  if (crash && !recording) return (crash = false), route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The voice engine stopped (exited early, code 139).' }) });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: recording ? '' : 'hey open my notes' }) });
}

// The synthetic mic: getUserMedia answers a WebAudio stream (a 300 Hz tone behind a gain the test schedules).
const FAKE_MIC = () => {
  const AC = window.AudioContext;
  let mic: any = null;
  const make = () => {
    if (mic) return mic;
    const ac = new AC();
    const osc = ac.createOscillator();
    osc.frequency.value = 300;
    const gain = ac.createGain();
    gain.gain.value = 0;
    const dest = ac.createMediaStreamDestination();
    dest.channelCount = 1;
    osc.connect(gain).connect(dest);
    osc.start();
    mic = { ac, gain, dest };
    return mic;
  };
  (window as any).__say = async (segs: [number, number][]) => {
    const m = make();
    await m.ac.resume();
    let t = m.ac.currentTime + 0.05;
    for (const [amp, secs] of segs) {
      m.gain.gain.setValueAtTime(amp, t);
      t += secs;
    }
    m.gain.gain.setValueAtTime(0, t);
    return (t - m.ac.currentTime) * 1000;
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const m = make();
    await m.ac.resume();
    return m.dest.stream;
  };
};

/** Decode an upload in the page and find its loud runs: [{ at, len }] in seconds, plus the duration. */
async function loudRuns(buf: Buffer, type: string) {
  return page.evaluate(
    async ({ b64, type }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const ac = new AudioContext();
      const ab = await ac.decodeAudioData(bytes.buffer);
      void ac.close();
      const x = ab.getChannelData(0);
      const win = Math.round(ab.sampleRate * 0.01);
      const runs: { at: number; len: number }[] = [];
      let start = -1;
      for (let i = 0; i + win <= x.length; i += win) {
        let s = 0;
        for (let j = i; j < i + win; j++) s += x[j] * x[j];
        const loud = Math.sqrt(s / win) > 0.03;
        if (loud && start < 0) start = i;
        if (!loud && start >= 0) (runs.push({ at: start / ab.sampleRate, len: (i - start) / ab.sampleRate }), (start = -1));
      }
      if (start >= 0) runs.push({ at: start / ab.sampleRate, len: (x.length - start) / ab.sampleRate });
      return { type, duration: ab.duration, runs };
    },
    { b64: buf.toString('base64'), type },
  );
}

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    // A speech-to-text URL: the "servers" engine, so a compressed take uploads the MediaRecorder's Opus.
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-prerolltest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 900, height: 760 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(FAKE_MIC);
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
  spawnSync('tmux', ['-L', `upa-prerolltest-${PORT}`, 'kill-server']);
});

/** Hands-free on (calibrated on silence), the burst / gap / speech pattern, then the take it sent. */
async function handsFreeTake(format: 'wav' | 'compressed', pattern: [number, number][] = [[0.3, 0.25], [0, 0.15], [0.3, 2.0]]) {
  finals.length = 0;
  previews.length = 0;
  await page.evaluate(async (f) => {
    const v = await import('/ui/voice.js' as any);
    v.setUploadFormat(f);
    const { talkToAssistant } = await import('/ui/app/talk.js' as any);
    await v.setHandsFree(true, talkToAssistant, { calibrate: true });
  }, format);
  await until('calibrated', () => page.evaluate(async () => (await import('/ui/voice.js' as any)).handsFreeState().phase === 'listening'));
  await sleep(1200); // the ring is full of room silence
  const t0 = Date.now();
  // By default "Hey" (250 ms), a 150 ms pause, then 2 s of speech.
  await page.evaluate((p) => (window as any).__say(p), pattern);
  await until('the take sent', () => finals.length > 0, 20_000);
  const wall = (Date.now() - t0) / 1000;
  await page.evaluate(async () => (await import('/ui/voice.js' as any)).setHandsFree(false));
  await until('idle', () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'idle'));
  const f = finals[0];
  const r = await loudRuns(f.body, f.type);
  const kept = f.kept.length ? await loudRuns(f.kept, f.keptType) : null;
  // The live preview: its first upload that decodes with sound in it.
  let preview: Awaited<ReturnType<typeof loudRuns>> | null = null;
  for (const p of previews) {
    const d = await loudRuns(p.body, p.type).catch(() => null);
    if (d?.runs.length) {
      preview = d;
      break;
    }
  }
  return { ...r, size: f.body.length, wall, kept, preview };
}

function assertStartsBeforeBurst(r: Awaited<ReturnType<typeof handsFreeTake>>, burstS = 0.25, gapS = 0.15) {
  const msg = JSON.stringify(r);
  assert.ok(r.runs.length >= 2, `the burst and the speech are both in the upload: ${msg}`);
  const [burst, speech] = r.runs;
  assert.ok(burst.at >= 0.05, `the upload starts before the burst (${burst.at.toFixed(3)} s of lead): ${msg}`);
  assert.ok(Math.abs(burst.len - burstS) <= 0.05, `the burst is whole (~${burstS * 1000} ms): ${msg}`);
  const gap = speech.at - (burst.at + burst.len);
  assert.ok(Math.abs(gap - gapS) <= 0.05, `then the ${gapS * 1000} ms gap: ${msg}`);
  assert.ok(speech.len >= 1.8, `then the sustained speech: ${msg}`);
}

/** The Resend copy has the pre-roll (and the burst whole), and so does the live preview. */
function assertKeptAndPreview(r: Awaited<ReturnType<typeof handsFreeTake>>) {
  assert.ok(r.kept, 'a copy was kept on the device');
  assertStartsBeforeBurst({ ...r, ...r.kept! });
  assert.ok(r.preview, `a live preview went up: ${JSON.stringify(r)}`);
  assert.ok(r.preview!.runs[0].at >= 0.05, `the live preview starts before the burst too: ${JSON.stringify(r.preview)}`);
}

describe('hands-free pre-roll reaches the upload (HANDSFREE-PREROLL1)', { skip, concurrency: false }, () => {
  test('WAV: the take starts before the short first word', { timeout: 90_000 }, async () => {
    const r = await handsFreeTake('wav');
    console.log('wav', JSON.stringify({ type: r.type, size: r.size, duration: r.duration, runs: r.runs }));
    assert.match(r.type, /^audio\/wav/);
    assertStartsBeforeBurst(r);
    assertKeptAndPreview(r);
  });

  test('compressed: stays compressed, and starts before the short first word', { timeout: 90_000 }, async () => {
    const r = await handsFreeTake('compressed');
    console.log('compressed', JSON.stringify({ type: r.type, size: r.size, duration: r.duration, runs: r.runs }));
    assert.match(r.type, /^audio\/(webm|mp4|ogg)/, 'hands-free takes stay compressed');
    assertStartsBeforeBurst(r);
    assertKeptAndPreview(r);
    // The take (2.4 s of tone, then the pause before sending) plus the pre-roll in front of the burst.
    const take = r.runs.at(-1)!.at + r.runs.at(-1)!.len - r.runs[0].at;
    assert.ok(r.duration >= take + 0.15, `duration ${r.duration.toFixed(2)} s ≥ take ${take.toFixed(2)} s + lead`);
  });

  test('compressed: a 150 ms first word too short to start the take, a 400 ms pause, then speech: the word is in it', { timeout: 90_000 }, async () => {
    // The VAD fires ~224 ms into the second word, ~774 ms after the first word began: outside the old 0.6 s pre-roll.
    const r = await handsFreeTake('compressed', [[0.3, 0.15], [0, 0.4], [0.3, 2.0]]);
    console.log('compressed-late', JSON.stringify({ type: r.type, size: r.size, duration: r.duration, runs: r.runs }));
    assert.match(r.type, /^audio\/(webm|mp4|ogg)/);
    assertStartsBeforeBurst(r, 0.15, 0.4);
    // It really started on the second word: the first word is more than the old 0.6 s pre-roll before the trigger.
    assert.ok(r.runs[0].at < 0.45, `the take started on the second word: ${JSON.stringify(r.runs)}`);
  });

  test('the voice engine crashes on a take: the words are kept with Resend, and hands-free hears the next ones by itself', { timeout: 90_000 }, async () => {
    finals.length = 0;
    crash = true;
    await page.evaluate(async () => {
      const v = await import('/ui/voice.js' as any);
      const { talkToAssistant } = await import('/ui/app/talk.js' as any);
      await v.setHandsFree(true, talkToAssistant, { calibrate: true });
    });
    const listening = () => page.evaluate(async () => (await import('/ui/voice.js' as any)).handsFreeState().phase === 'listening');
    await until('listening', listening);
    await sleep(1200);
    await page.evaluate(() => (window as any).__say([[0.3, 2.0]]));
    await until('the first take', () => finals.length === 1);
    await page.waitForSelector('.vf-failed .vf-resend');
    await until('listening again', listening);
    await sleep(1200);
    await page.evaluate(() => (window as any).__say([[0.3, 2.0]]));
    await until('the next take, nothing pressed', () => finals.length === 2);
    await page.waitForSelector('.msg.user:has-text("hey open my notes")');
    assert.equal(await page.locator('.vf-failed .vf-resend').count(), 1, 'the first one still waits for Resend');
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).setHandsFree(false));
  });
});
