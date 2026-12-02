import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The listening beep at the start of every take, in the real panel (headless Chromium, a fake mic), heard as the audio
// the page renders: every node connected to an AudioContext's destination is also tapped by a ScriptProcessor that
// keeps the non-silent blocks. A suspended context renders nothing, so this sees what a speaker would play. Checked:
// the first take after load (with the browser's default autoplay rules, and with them off as in the desk's Electron
// shell), the talk button, the clicker (F8, a bridge action), push-to-talk, a warm mic; the cold mic opens after the
// beep. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-beep-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
const browsers: Browser[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
const idle = (p: Page) => until('idle', () => vs(p, "v.voice.state === 'idle'"), 15_000);

type Block = { t: number; rate: number; peak: number; data: number[] };

/** The tone in a block, by zero crossings (Hz). */
function pitch(b: Block) {
  let z = 0;
  for (let i = 1; i < b.data.length; i++) if ((b.data[i - 1]! < 0) !== (b.data[i]! < 0)) z++;
  return (z / 2) * (b.rate / b.data.length);
}

/** A panel in a new browser context; `autoplay` false: the browser's default rules (audio only after a gesture). */
async function panel(autoplay: boolean) {
  const { chromium } = await import('playwright-core');
  const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
  if (autoplay) args.push('--autoplay-policy=no-user-gesture-required');
  const browser = await chromium.launch({ executablePath: CHROME, args });
  browsers.push(browser);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(() => {
    const w = window as any;
    w.__out = [];
    w.__gum = [];
    const taps = new WeakMap();
    const connect = AudioNode.prototype.connect as any;
    (AudioNode.prototype as any).connect = function (dest: any, ...rest: any[]) {
      const r = connect.call(this, dest, ...rest);
      const c = this.context as AudioContext;
      if (dest === c.destination) {
        let tap = taps.get(c);
        if (!tap) {
          tap = c.createScriptProcessor(512, 1, 1);
          tap.onaudioprocess = (e: AudioProcessingEvent) => {
            const d = e.inputBuffer.getChannelData(0);
            let peak = 0;
            for (const x of d) peak = Math.max(peak, Math.abs(x));
            if (peak > 1e-4) w.__out.push({ t: performance.now(), rate: c.sampleRate, peak, data: Array.from(d) });
          };
          connect.call(tap, c.destination);
          taps.set(c, tap);
        }
        connect.call(this, tap);
      }
      return r;
    };
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => (w.__gum.push(performance.now()), gum(c));
  });
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: 'hello' }) }));
  await ctx.route('**/api/chat', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ message: {} }) }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('#btn-talk');
  await page.evaluate(() => localStorage.setItem('upa.voiceFormat', 'wav'));
  return page;
}

/**
 * Start a take with `start`, and return the beep as rendered: the blocks from the start on, until the mic opened
 * (cold) or 600 ms. Then cancel the take.
 */
async function takeBeep(page: Page, start: () => Promise<unknown>) {
  const t0: number = await page.evaluate(() => ((window as any).__out.length = 0, performance.now()));
  await start();
  await until('recording', () => vs(page, "v.voice.state === 'rec' && v.voice.level.length > 0"));
  await sleep(300);
  const out: Block[] = await page.evaluate(() => (window as any).__out.slice());
  const gum: number[] = await page.evaluate((t0) => (window as any).__gum.filter((t: number) => t >= t0), t0);
  await vs(page, 'v.stopListening(false)');
  await idle(page);
  const loud = out.filter((b) => b.peak > 0.05);
  return { t0, loud, gum };
}

function assertBeep(what: string, b: Awaited<ReturnType<typeof takeBeep>>, coldMic: boolean) {
  assert.ok(b.loud.length >= 3, `${what}: the beep was rendered (${b.loud.length} loud blocks)`);
  const first = b.loud[0]!.t - b.t0;
  assert.ok(first < 800, `${what}: within 800 ms of the press (${first.toFixed(0)} ms)`);
  const peak = Math.max(...b.loud.map((x) => x.peak));
  assert.ok(peak > 0.12 && peak < 0.2, `${what}: at the cue level (${peak.toFixed(3)})`);
  // Its two notes: 660 Hz, then 880 Hz.
  const tones = b.loud.filter((x) => x.peak > 0.12).map(pitch);
  assert.ok(tones.some((f) => Math.abs(f - 660) < 60), `${what}: 660 Hz (${tones.map((f) => f.toFixed(0))})`);
  assert.ok(tones.some((f) => Math.abs(f - 880) < 60), `${what}: 880 Hz (${tones.map((f) => f.toFixed(0))})`);
  assert.ok(tones.findIndex((f) => Math.abs(f - 660) < 60) < tones.findLastIndex((f) => Math.abs(f - 880) < 60), `${what}: rising`);
  if (coldMic) {
    assert.equal(b.gum.length, 1, `${what}: the mic opened once`);
    const lastLoud = b.loud.at(-1)!.t;
    // ScriptProcessor blocks are timed when processed (a block of 512 is ~11 ms): allow a little.
    assert.ok(b.gum[0]! >= lastLoud - 60, `${what}: the cold mic opened after the beep (${(b.gum[0]! - lastLoud).toFixed(0)} ms)`);
  } else assert.equal(b.gum.length, 0, `${what}: the warm mic was reused`);
}

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-beeptest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
});

after(async () => {
  for (const b of browsers) await b.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-beeptest-${PORT}`, 'kill-server']);
});

describe('the listening beep', { skip, concurrency: false }, () => {
  test('default autoplay rules: the first take after load (the talk button is the first gesture), then a warm mic', { timeout: 60_000 }, async () => {
    const page = await panel(false);
    assertBeep('first take', await takeBeep(page, () => page.click('#btn-talk')), true);
    assertBeep('second take, talk button', await takeBeep(page, () => page.click('#btn-talk')), false);
    assertBeep('clicker F8', await takeBeep(page, () => page.keyboard.press('F8')), false);
  });

  test('a clicker key as the first gesture after load', { timeout: 60_000 }, async () => {
    const page = await panel(false);
    assertBeep('first take by F8', await takeBeep(page, () => page.keyboard.press('F8')), true);
  });

  test('autoplay allowed (the desk\'s Electron shell): a bridge action with no gesture at all, then push-to-talk', { timeout: 60_000 }, async () => {
    const page = await panel(true);
    const bridge = (d: unknown) => page.evaluate(async (d) => (await import('/ui/clicker.js' as any)).fromBridge(d), d);
    assertBeep('first take by a bridge action', await takeBeep(page, () => bridge({ type: 'action', action: 'talk', code: 'KEY_PAGEDOWN' })), true);
    // Push-to-talk: held, the take starts with the beep; let go, it is sent.
    const t = await takeBeep(page, async () => {
      await page.keyboard.down('F8');
    });
    await page.keyboard.up('F8');
    assertBeep('push-to-talk', t, false);
  });

  test('the beeps off (the bell): no listening beep, the take still starts', { timeout: 60_000 }, async () => {
    const page = await panel(true);
    await page.evaluate(() => localStorage.setItem('upa.cue', '0'));
    await page.reload();
    await page.waitForSelector('#btn-talk');
    const b = await takeBeep(page, () => page.click('#btn-talk'));
    assert.equal(b.loud.length, 0);
    assert.equal(b.gum.length, 1);
  });
});
