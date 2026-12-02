import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The panel's take limit in the real panel (headless Chromium, a fake mic, a fake clock): a take isn't stopped before
// the server's limit (20 minutes), says "2 minutes left" with a beep at 18, and at 20 stops and sends what was said.
// The transcript is faked. Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-limit-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const MIN = 60_000;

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
const voice = (p: Page) => p.evaluate(async () => {
  const v = (await import('/ui/voice.js' as any)).voice;
  return { state: v.state as string, warn: v.warn as string, status: v.status as string, hint: v.hint as string };
});
const overlay = (p: Page) => p.evaluate(() => document.querySelector('.vo-status')?.textContent ?? '');

before(async () => {
  if (skip) return;
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-limittest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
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
    w.__warnings = 0;
    addEventListener('upa:take-warning', () => w.__warnings++);
  });
  // Previews and the final pass: all "heard" the same.
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: 'the whole lesson script' }) }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-limittest-${PORT}`, 'kill-server']);
});

describe('the panel\'s take limit', { skip, concurrency: false }, () => {
  test('a take runs to 20 minutes: a warning at 18, then it stops and is sent', { timeout: 120_000 }, async () => {
    await page.clock.install();
    await page.goto(BASE);
    await page.waitForSelector('#input', { state: 'attached' });
    assert.equal((await (await fetch(`${BASE}/api/voice/status`)).json()).maxTakeS, 1200);
    await page.click('#btn-talk');
    // Recording once the mic is open (the meter runs).
    await until('listening', async () => (await page.clock.runFor(20), await page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.level.length > 0)));
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).onVoice((v: any) => ((window as any).__hints ??= new Set()).add(v.hint)));
    await page.clock.runFor(1000);
    assert.match(await overlay(page), /● 0:01/);

    // Well past the old 4 and 5 minute limits: still recording, no warning yet.
    await page.clock.fastForward(10 * MIN);
    await page.clock.runFor(300);
    assert.equal((await voice(page)).state, 'rec');
    await page.clock.fastForward(8 * MIN - 2300); // 17:59
    await page.clock.runFor(300);
    let v = await voice(page);
    assert.equal(v.state, 'rec');
    assert.equal(v.warn, '');
    assert.equal(await page.evaluate(() => (window as any).__warnings), 0);

    // 18:00: "2 minutes left", with the beep, next to the time.
    await page.clock.runFor(2000);
    v = await voice(page);
    assert.equal(v.state, 'rec');
    assert.equal(v.warn, '2 minutes left');
    assert.equal(await page.evaluate(() => (window as any).__warnings), 1);
    assert.match(await overlay(page), /● 18:0\d · 2 minutes left/);

    // 19:59: still recording, one warning only.
    await page.clock.fastForward(2 * MIN - 2300);
    await page.clock.runFor(300);
    assert.equal((await voice(page)).state, 'rec');
    assert.equal(await page.evaluate(() => (window as any).__warnings), 1);

    // 20:00: stopped and sent, not dropped.
    await page.clock.runFor(2000);
    await until('stopped', async () => (await voice(page)).state !== 'rec');
    const hints = await page.evaluate(() => [...(window as any).__hints] as string[]);
    assert.ok(hints.some((h) => /^20 minute limit · full pass over 20:0\d → Assistant/.test(h)), hints.join(' | '));
    const sent = await until('sent', async () => {
      await page.clock.runFor(200);
      const s = (await (await fetch(`${BASE}/api/state`)).json()) as any;
      return s.chat.findLast((m: any) => m.role === 'user' && m.text === 'the whole lesson script');
    }, 20_000);
    assert.equal(sent.meta?.voice, true);
  });
});
