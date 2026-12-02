import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { agentPorts, freePort, tmpDir } from './harness.ts';

// The cues after a send in the real panel (headless Chromium, a fake mic): only one sound, thinking when the turn starts
// (once, however late), or not landed when nothing comes back in 6 s (no "received" cue since 0.6.0); the waiting ticks,
// the settings in the voice menu, Test cues, review mode, and what was said during a take waiting for the thinking cue. The server runs without agents: the master's status events are injected
// into the panel's EventSource; the transcript is faked. Each cue is recorded from its upa:cue event, and the WebAudio
// buffer sources started and stopped are counted. Also: listening, the tick and not landed are the Android app's sounds,
// sample for sample; thinking is a short soft double beep on the web.
// Skips when there is no Chromium.

const REPO = path.resolve(import.meta.dirname, '..');
const CHROME = [process.env.CHROMIUM_PATH, '/usr/local/bin/chromium'].find((p) => p && fs.existsSync(p));
const skip = CHROME ? false : 'needs Chromium (CHROMIUM_PATH)';
const HOME = tmpDir('upa-cues-');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = 'cues-test-token';

let server: ChildProcess;
let browser: Browser;
let ctx: BrowserContext;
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
  return (await r.json()) as any;
};

const cues = (p: Page) => p.evaluate(() => (window as any).__cues.slice() as string[]);
const audio = (p: Page) => p.evaluate(() => ({ started: (window as any).__started as number, stopped: (window as any).__stopped as number }));
const voiceState = (p: Page) => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state as string);
/** Recording, the mic open (a cold mic opens after the listening beep). */
const live = (p: Page) => until('the mic', () => p.evaluate(async () => (await import('/ui/voice.js' as any)).voice.level.length > 0));
/** The master's status, as the server's event stream would say it. */
const master = (p: Page, status: string) => p.evaluate((status) => (window as any).__inject({ type: 'master', status: { status } }), status);

/** A fresh panel with these cue settings (localStorage), the cue log empty. */
async function openPanel(p: Page, settings: Record<string, string> = {}) {
  await p.goto(BASE);
  await p.evaluate((s) => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('upa.cue') || k === 'upa.review') localStorage.removeItem(k);
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
  }, settings);
  await p.reload();
  await p.waitForSelector('#input', { state: 'attached' });
  // The panel opens its stream after its first fetches: slower than the default wait when the machine is busy.
  await until('the event stream', () => p.evaluate(() => (window as any).__es.length > 0), 30_000);
  await master(p, 'idle');
  await p.mouse.click(5, 300); // a gesture: the AudioContext starts
  await p.evaluate(() => ((window as any).__cues.length = 0));
}

/** Talk, then send what was heard (to the assistant, or with the selector of another talk button). */
async function say(p: Page, button = '#btn-talk') {
  await p.click(button);
  await until('listening', async () => (await voiceState(p)) === 'rec');
  await live(p);
  await sleep(700);
  await p.click(button);
  await until('sent', async () => (await voiceState(p)) === 'idle', 15_000);
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], {
    env: { ...process.env, UPA_HOME: HOME, ...agentPorts(PORT), UPA_NO_AGENTS: '1', UPA_PASSWORD: '', UPA_TMUX_SOCKET: `upa-cuetest-${PORT}`, UPA_ASR_URL: 'http://127.0.0.1:1', UPA_TTS_URL: 'http://127.0.0.1:1', UPA_TOOLS: 'none' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout!.on('data', (d) => String(d).includes('upa: http') && resolve());
    server.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  await ctx.addInitScript(() => {
    const w = window as any;
    w.__cues = [];
    w.__started = 0;
    w.__stopped = 0;
    w.__order = [];
    addEventListener('upa:cue', (e: any) => (w.__cues.push(e.detail.cue), w.__order.push(`cue:${e.detail.cue}`)));
    const f = window.fetch;
    window.fetch = (input: any, init?: any) => {
      if (String(input?.url ?? input).includes('/api/voice/tts')) w.__order.push(`tts:${JSON.parse(init?.body ?? '{}').text}`);
      return f(input, init);
    };
    addEventListener('upa:cue-stop', () => w.__cues.push('stop'));
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...a: any[]) {
      w.__started++;
      return start.apply(this, a as any);
    };
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function (...a: any[]) {
      w.__stopped++;
      return stop.apply(this, a as any);
    };
    // The panel's event stream, so a test can say what the server would.
    const ES = window.EventSource;
    w.__es = [];
    w.EventSource = class extends ES {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        w.__es.push(this);
      }
    };
    w.__inject = (e: unknown) => w.__es.at(-1).onmessage({ data: JSON.stringify(e) });
  });
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: 'what is on my calendar' }) }));
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', `upa-cuetest-${PORT}`, 'kill-server']);
});

describe('the cues after a send', { skip, concurrency: false }, () => {
  test('a voice turn: no sound when it lands, only thinking when the turn starts, once', { timeout: 40_000 }, async () => {
    await openPanel(page);
    const a0 = await audio(page);
    await say(page);
    await sleep(1000);
    assert.deepEqual(await cues(page), [], 'no received cue');
    await master(page, 'working');
    await until('thinking', async () => (await cues(page)).length === 1);
    assert.deepEqual(await cues(page), ['thinking']);
    assert.equal((await audio(page)).started - a0.started, 2, 'two sounds started in WebAudio: the listening beep, thinking');
    // The turn ends, another starts (not this tab's): no second thinking.
    await master(page, 'idle');
    await master(page, 'working');
    await sleep(500);
    assert.deepEqual(await cues(page), ['thinking']);
  });

  test('a typed message: no cues by default; with "For typed messages too", thinking', { timeout: 40_000 }, async () => {
    await openPanel(page);
    await page.fill('#input', 'typed hello');
    await page.press('#input', 'Enter');
    await until('sent', async () => (await page.inputValue('#input')) === '');
    await sleep(500);
    await master(page, 'working');
    await sleep(500);
    assert.deepEqual(await cues(page), []);

    await openPanel(page, { 'upa.cueTyped': '1' });
    await page.fill('#input', 'typed hello again');
    await page.press('#input', 'Enter');
    await until('sent', async () => (await page.inputValue('#input')) === '');
    await sleep(500);
    await master(page, 'working');
    await until('thinking', async () => (await cues(page)).length === 1);
    assert.deepEqual(await cues(page), ['thinking']);
  });

  test('a long queue: waiting ticks (with the setting), then thinking when the turn starts, however late', { timeout: 60_000 }, async () => {
    await openPanel(page, { 'upa.cueTicks': '1' });
    await master(page, 'working'); // busy with another turn: the message waits in the inbox
    await say(page);
    await sleep(11_500); // past the 8 s the old cue waited
    const queued = await cues(page);
    assert.ok(!queued.includes('received'));
    assert.ok(queued.filter((c) => c === 'tick').length >= 2, `ticks every 5 s: ${queued}`);
    assert.ok(!queued.includes('thinking'));
    await master(page, 'idle');
    await master(page, 'working');
    await until('thinking', async () => (await cues(page)).includes('thinking'));
    const n = (await cues(page)).length;
    await sleep(5_500);
    assert.equal((await cues(page)).length, n, 'no ticks once the turn started');

    // Ticks are off by default.
    await openPanel(page);
    await master(page, 'working');
    await say(page);
    await sleep(6_000);
    assert.deepEqual(await cues(page), []);
  });

  test('cancel, a new take or a spoken reply stops the thinking cue', { timeout: 60_000 }, async () => {
    // The cue is short (270 ms): what stops it runs in the page the moment it starts.
    const thinking = async (then: string) => {
      await say(page);
      await sleep(300);
      await page.evaluate((then) => {
        const w = window as any;
        w.__stoppedAtCue = null;
        const on = (e: any) => {
          if (e.detail.cue !== 'thinking') return;
          removeEventListener('upa:cue', on);
          w.__stoppedAtCue = w.__stopped;
          // Named actions, not code: the panel's CSP has no eval (server/panelauth.ts).
          const run: Record<string, () => unknown> = {
            cancel: async () => (await import('/ui/clicker.js' as any)).clickerAction('hold-down'), // hold ▼: cancel
            take: () => document.getElementById('btn-talk')!.click(), // a new take
            reply: async () => void (await import('/ui/voice.js' as any)).speak('Here is your calendar.'),
          };
          setTimeout(() => run[then]!(), 30);
        };
        addEventListener('upa:cue', on);
      }, then);
      await master(page, 'working');
      await until('thinking', async () => (await cues(page)).includes('thinking'));
      return () => page.evaluate(() => (window as any).__stopped > (window as any).__stoppedAtCue);
    };
    await openPanel(page);
    let stopped = await thinking('cancel'); // hold ▼: cancel
    await until('stop', async () => (await cues(page)).includes('stop'));
    assert.deepEqual(await cues(page), ['thinking', 'stop']);
    assert.ok(await stopped(), 'its sound stopped');

    await openPanel(page);
    stopped = await thinking('take'); // a new take
    await until('listening', async () => (await voiceState(page)) === 'rec');
    await until('stop', async () => (await cues(page)).includes('stop'));
    assert.deepEqual(await cues(page), ['thinking', 'stop']);
    assert.ok(await stopped());
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopListening(false));

    await openPanel(page);
    await page.route('**/api/voice/tts', (r) => r.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() }));
    stopped = await thinking('reply');
    await until('stopped by the reply', async () => (await cues(page)).includes('stop'));
    assert.deepEqual(await cues(page), ['thinking', 'stop']);
    assert.ok(await stopped());
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopSpeaking());
    await page.unroute('**/api/voice/tts');
  });

  test('nothing back from the server in 6 s: not landed (and a late answer still gets its thinking cue)', { timeout: 40_000 }, async () => {
    await openPanel(page);
    let answer: () => void = () => {};
    const held = new Promise<void>((r) => (answer = r));
    await page.route('**/api/chat', async (r) => (await held, r.continue().catch(() => {})));
    try {
      await page.click('#btn-talk');
      await until('listening', async () => (await voiceState(page)) === 'rec');
      // The take's clock starts when the mic is open: released 700 ms after 'rec' on a busy runner, it was under
      // 0.4 s, "Too short, nothing sent", and no not-landed ever came (CI 0.4.6, run 46481283559).
      await live(page);
      await sleep(700);
      const t0 = Date.now();
      await page.click('#btn-talk');
      await until('not landed', async () => (await cues(page)).includes('not-landed'), 15_000);
      const secs = (Date.now() - t0) / 1000;
      assert.ok(secs > 5.5 && secs < 10, `after about 6 s: ${secs}`);
      assert.deepEqual(await cues(page), ['not-landed']);
      assert.match((await page.locator('#toast').textContent()) ?? '', /No answer/);
    } finally {
      // Whatever happened above: the held request goes through and the route is gone (a leftover held every later
      // test's /api/chat and failed them too).
      answer();
      await until('idle', async () => (await voiceState(page)) === 'idle').finally(() => page.unroute('**/api/chat'));
    }
    assert.deepEqual(await cues(page), ['not-landed'], 'landing late makes no sound');
    await master(page, 'working');
    await until('thinking late', async () => (await cues(page)).includes('thinking'));
  });

  test('settings: the menu switches; all off (Beeps) or one off is silent for it', { timeout: 60_000 }, async () => {
    // An old "received" switch (before 0.6.0) is dropped quietly.
    await openPanel(page, { 'upa.cueReceived': '0' });
    assert.equal(await page.evaluate(() => localStorage.getItem('upa.cueReceived')), null);
    await page.click('#btn-voice-opts');
    const sw = (k: string) => page.locator(`.vo-menu .vo-cue[data-cue="${k}"]`);
    assert.equal(await sw('received').count(), 0, 'no received switch');
    for (const [k, on] of [['on', 'true'], ['thinking', 'true'], ['ticks', 'false'], ['typed', 'false']]) assert.equal(await sw(k).getAttribute('aria-checked'), on, k);
    if (process.env.SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'voice-feedback-menu.png') });
    await sw('thinking').click();
    assert.equal(await sw('thinking').getAttribute('aria-checked'), 'false');
    assert.ok(await page.locator('.vo-menu').isVisible(), 'the menu stays open');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => localStorage.getItem('upa.cueThinking')), '0');
    await say(page);
    await sleep(800);
    await master(page, 'working');
    await sleep(800);
    assert.deepEqual(await cues(page), [], 'thinking off: nothing after a send');

    // Beeps off (the menu's switch, the same as the bell): nothing at all, not even not landed.
    await openPanel(page);
    await page.click('#btn-voice-opts');
    await sw('on').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#btn-cue').getAttribute('aria-pressed'), 'false', 'the bell follows');
    await page.evaluate(() => ((window as any).__cues.length = 0));
    await say(page);
    await sleep(800);
    await master(page, 'working');
    await sleep(500);
    let answer: () => void = () => {};
    const held = new Promise<void>((r) => (answer = r));
    let posted = false;
    await page.route('**/api/chat', async (r) => ((posted = true), await held, r.continue().catch(() => {}))); // not answered in time
    try {
      await master(page, 'idle');
      await page.click('#btn-talk');
      await until('listening', async () => (await voiceState(page)) === 'rec');
      await live(page); // a take long enough to be sent (see "nothing back" above)
      await sleep(700);
      await page.click('#btn-talk');
      await until('the take sent', () => posted, 15_000);
      await sleep(7_500);
      assert.deepEqual(await cues(page), []);
    } finally {
      answer();
      await until('idle', async () => (await voiceState(page)) === 'idle').finally(() => page.unroute('**/api/chat'));
    }
  });

  test('Test cues plays every cue in order, even with the beeps off', { timeout: 30_000 }, async () => {
    await openPanel(page, { 'upa.cue': '0' });
    const a0 = await audio(page);
    await page.click('#btn-voice-opts');
    await page.locator('.vo-menu .vo-test').click();
    assert.deepEqual(await cues(page), ['thinking', 'tick', 'tick', 'not-landed']);
    assert.equal((await audio(page)).started - a0.started, 4);
  });

  test('review mode: a spoken note about the item gets the thinking cue too', { timeout: 40_000 }, async () => {
    await openPanel(page);
    await agent('canvas_show', { title: 'Spring offers', html: '<!doctype html><h1>Spring offers</h1>' });
    await page.waitForSelector('iframe.frame');
    await page.click('#btn-review');
    await until('review mode', () => page.evaluate(() => document.body.classList.contains('review')));
    await page.evaluate(() => ((window as any).__cues.length = 0));
    await say(page, '.review-ctl .rc-talk');
    await sleep(500);
    await master(page, 'working');
    await until('thinking', async () => (await cues(page)).length === 1);
    assert.deepEqual(await cues(page), ['thinking']);
    await page.keyboard.press('Escape');
  });

  test('said during a take, then the turn starts at once: the thinking cue first, then what was held', { timeout: 60_000 }, async () => {
    await openPanel(page);
    await page.route('**/api/voice/tts', (r) => r.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav(1) }));
    await page.evaluate(() => ((window as any).__order.length = 0));
    await page.click('#btn-talk');
    await until('listening', async () => (await voiceState(page)) === 'rec');
    await live(page);
    await page.evaluate(async () => void (await import('/ui/voice.js' as any)).speak('An earlier reply.'));
    await sleep(700);
    // Send; the moment the take lands, the assistant starts on it.
    const sent = page.waitForResponse((r) => r.url().includes('/api/chat'));
    await page.click('#btn-talk');
    await sent;
    await master(page, 'working');
    await until('spoken', async () => (await page.evaluate(() => (window as any).__order.slice() as string[])).includes('tts:An earlier reply.'), 15_000);
    const order: string[] = await page.evaluate(() => (window as any).__order.slice());
    assert.deepEqual(order, ['cue:thinking', 'tts:An earlier reply.']);
    await page.evaluate(async () => (await import('/ui/voice.js' as any)).stopSpeaking());
    await page.unroute('**/api/voice/tts');
  });
});

describe('the cue sounds', () => {
  test('listening, the tick and not landed match the Android app 0.6.0 cues sample for sample (with its 80 ms lead)', async () => {
    const { renderCue } = await import('../web/cue.js' as any);
    const dir = '/agent/master/drafts/android-app/cues-0.6.0';
    const files: Record<string, string> = { listening: '1-listening.wav', tick: '4-waiting-tick.wav', 'not-landed': '5-not-landed.wav' };
    const durations: Record<string, number> = { listening: 220, tick: 40, 'not-landed': 350 };
    for (const [name, ms] of Object.entries(durations)) {
      const pcm: Float32Array = renderCue(name, 22050, 0.45, 0);
      assert.ok(Math.abs(pcm.length - Math.floor((22050 * ms) / 1000)) <= 2, `${name}: ${ms} ms`);
      let peak = 0;
      for (const x of pcm) peak = Math.max(peak, Math.abs(x));
      assert.ok(Math.abs(peak - (name === 'tick' ? 0.45 / 4 : 0.45)) < 1e-6, `${name} peak`);
      const f = path.join(dir, files[name]);
      if (!fs.existsSync(f)) continue; // the reference WAVs are on the dev machine only
      const b = fs.readFileSync(f);
      const at = b.indexOf('data') + 8;
      const wav = new Float64Array((b.length - at) / 2).map((_, i) => b.readInt16LE(at + i * 2) / 32768);
      const mine: Float32Array = renderCue(name, 22050, 0.45, 80);
      assert.equal(mine.length, wav.length, `${name} length`);
      let maxDiff = 0;
      for (let i = 0; i < wav.length; i++) maxDiff = Math.max(maxDiff, Math.abs(wav[i] - mine[i]));
      assert.ok(maxDiff < 2 / 32768 + 1e-6, `${name}: within a sample step of the WAV (${maxDiff})`);
    }
    assert.throws(() => renderCue('received'), /no cue received/, 'the received cue is gone');
  });

  test('the thinking cue on the web: a short soft double beep (250-350 ms, quieter than listening, 600-1300 Hz)', async () => {
    const { renderCue, THINKING_MS, CUE_PEAK } = await import('../web/cue.js' as any);
    assert.ok(THINKING_MS >= 250 && THINKING_MS <= 350, `${THINKING_MS} ms`);
    const rate = 22050;
    const pcm: Float32Array = renderCue('thinking', rate, CUE_PEAK, 0);
    assert.equal(pcm.length, Math.floor((rate * THINKING_MS) / 1000));
    const peakOf = (a: Float32Array) => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    const peak = peakOf(pcm);
    const listening = peakOf(renderCue('listening', rate, CUE_PEAK, 0));
    assert.ok(peak <= listening * 0.6, `quieter than the listening beep (${peak.toFixed(3)} vs ${listening.toFixed(3)})`);
    assert.ok(peak >= listening * 0.3, `still audible (${peak.toFixed(3)})`);
    // Two beeps: loud, a silent gap, loud (in 10 ms windows).
    const win = rate / 100;
    const env = Array.from({ length: Math.floor(pcm.length / win) }, (_, k) => peakOf(pcm.subarray(k * win, (k + 1) * win)));
    const on = env.map((x) => x > peak * 0.3);
    const runs = on.reduce((n, x, i) => n + (x && !on[i - 1] ? 1 : 0), 0);
    assert.equal(runs, 2, `two beeps: ${on.map((x) => (x ? '#' : '.')).join('')}`);
    // Soft edges: it starts and ends in silence (no click).
    assert.ok(Math.abs(pcm[0]!) < 1e-3 && Math.abs(pcm.at(-1)!) < 1e-3);
    assert.ok(peakOf(pcm.subarray(0, Math.floor(rate * 0.005))) < peak * 0.2, 'a gentle attack');
    // Energy by band (Goertzel every 10 Hz is enough for a share).
    let inBand = 0, total = 0;
    for (let f = 10; f < rate / 2; f += 10) {
      const w = (2 * Math.PI * f) / rate, c = 2 * Math.cos(w);
      let s1 = 0, s2 = 0;
      for (let i = 0; i < pcm.length; i += 1) {
        const s0 = pcm[i]! + c * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const p = s1 * s1 + s2 * s2 - c * s1 * s2;
      total += p;
      if (f >= 600 && f <= 1300) inBand += p;
    }
    assert.ok(inBand / total >= 0.95, `share in band ${(inBand / total).toFixed(4)}`);
  });

  test('the photo cue (a photo staged from the desk): Android\'s PHOTO, A6 twice, 160 ms, softer', async () => {
    const { renderCue } = await import('../web/cue.js' as any);
    const pcm: Float32Array = renderCue('photo', 22050, 0.45, 0);
    assert.equal(pcm.length, [50, 40, 70].reduce((n, ms) => n + Math.floor((22050 * ms) / 1000), 0));
    assert.ok(Math.abs(pcm.reduce((m, x) => Math.max(m, Math.abs(x)), 0) - 0.45 * 0.6) < 1e-6);
    let z = 0;
    for (let i = 1; i < 1102; i++) if ((pcm[i - 1]! < 0) !== (pcm[i]! < 0)) z++;
    assert.ok(Math.abs((z / 2) * (22050 / 1102) - 1760) < 40, 'A6');
  });

  test("Android's cue files are unchanged (the web's thinking cue is its own)", () => {
    const dir = '/agent/master/drafts/android-app/cues-0.6.0';
    const f = path.join(dir, '3-thinking.wav');
    if (!fs.existsSync(f)) return; // the reference WAVs are on the dev machine only
    // 3.2 s of 16-bit mono at 22050 Hz with the 80 ms lead: the chime stays on Android.
    const b = fs.readFileSync(f);
    assert.equal((b.length - (b.indexOf('data') + 8)) / 2, Math.floor((22050 * 3280) / 1000));
  });
});

function silentWav(secs = 2.5, rate = 16000) {
  const n = secs * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}
