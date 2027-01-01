import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { pcmToWav } from '../server/voice.ts';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// Kriya One on a phone (0.4.11 MV1–MV3), in the real panel: headless Chromium emulating a phone (390×844, touch) and a
// desktop, a fake mic, the transcription and the spoken reply faked (the voice servers' routes), navigator.wakeLock
// replaced by a recorder. Checks:
//   MV3  the blue Send button sends a take being recorded when "Send button sends the recording too" is on (the
//        default), and doesn't when it is off (the take keeps recording; the mic still sends it): phone and desktop;
//   MV1  the screen wake lock is asked for while recording and let go after the linger (shortened here);
//   MV2  voice-only mode from the bar's switch and the ⋯ menu: the big button starts a take and sends it, the reply
//        shows small and is spoken, × and a swipe cancel, "Full panel" goes back; it opens again after a reload.
// Screenshots (light and dark, phone and desktop) go to KRIYA_SHOTS when it is set. Skips without Chromium.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const ROOT = tmpDir('kriya-mobilevoice-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-mobilevoice-${PORT}`;
const PASSWORD = 'mobile voice password';
const TOKEN = 'mobilevoice-test-token';
const SHOTS = process.env.KRIYA_SHOTS ?? '';
const HEARD = 'what is on my calendar today';

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const errors: string[] = [];

function navigate(p: string): Promise<string> {
  return new Promise((resolve, reject) =>
    http.get(BASE + p, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', ...(cookie ? { cookie } : {}) } }, (r) => {
      let s = '';
      r.setEncoding('utf8');
      r.on('data', (c) => (s += c));
      r.on('end', () => resolve(s));
    }).on('error', reject));
}
async function call(method: string, p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const agent = async (verb: string, args: unknown) => {
  const r = await fetch(`${BASE}/api/agent/${verb}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};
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

const wav = pcmToWav(Buffer.alloc(16000 * 2), 16000); // 1 s of silence
/** A context: a phone (touch, 390×844) or a desktop; light or dark; the voice routes faked; navigator.wakeLock recorded. */
async function context(o: { phone: boolean; dark?: boolean; linger?: number; prefs?: Record<string, string> }) {
  const ctx = await browser.newContext({
    viewport: o.phone ? { width: 390, height: 844 } : { width: 1280, height: 820 },
    ...(o.phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    colorScheme: o.dark ? 'dark' : 'light',
  });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  const c = cookie.split('=');
  await ctx.addCookies([{ name: c[0]!, value: c.slice(1).join('='), url: BASE }]);
  await ctx.addInitScript(({ linger, prefs }) => {
    const w = window as any;
    w.__wake = { requests: 0, releases: 0, held: 0 };
    try {
      if (linger) localStorage.setItem('upa.wakeLingerMs', String(linger));
      for (const [k, v] of Object.entries(prefs ?? {})) localStorage.setItem(k, v);
    } catch {}
    // The Screen Wake Lock, recorded (headless Chromium may refuse the real one): request / release counted.
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          w.__wake.requests++;
          w.__wake.held++;
          const rl: (() => void)[] = [];
          const s = { released: false, type: 'screen', addEventListener: (k: string, f: () => void) => k === 'release' && rl.push(f), release: async () => {
            if (s.released) return;
            s.released = true;
            w.__wake.releases++;
            w.__wake.held--;
            rl.forEach((f) => f());
          } };
          return s;
        },
      },
    });
  }, { linger: o.linger ?? 0, prefs: o.prefs ?? {} });
  await ctx.route('**/api/voice/tts', (r) => r.fulfill({ status: 200, contentType: 'audio/wav', headers: { 'x-tts-parts': '1' }, body: wav }));
  await ctx.route('**/api/voice/transcribe', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: HEARD }) }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // What the page asked the server: "chat:<text>" (a message or a take sent), "tts:<text>" (a reply spoken).
  const seen: string[] = [];
  (page as any).__seen = seen;
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (r.method() !== 'POST') return;
    const body = (() => {
      try {
        return JSON.parse(r.postData() ?? '{}');
      } catch {
        return {};
      }
    })();
    if (u.pathname === '/api/chat') seen.push(`chat:${body.text}`);
    if (u.pathname === '/api/voice/tts') seen.push(`tts:${body.text}`);
  });
  await page.goto(BASE);
  await page.waitForSelector('#btn-mic', { state: 'attached' });
  await page.waitForFunction(() => !document.body.classList.contains('booting'));
  return { ctx, page };
}

const vs = (p: Page, js: string) => p.evaluate(`import('/ui/voice.js').then((v) => (${js}))`) as Promise<any>;
const state = (p: Page) => vs(p, 'v.voice.state') as Promise<string>;
/** Recording, for a second (a take under 0.4 s is "too short" and not sent). */
const recording = async (p: Page) => (await until('recording', () => vs(p, "v.voice.state === 'rec' && v.voice.level.length > 0")), await sleep(1000));
const idle = (p: Page) => until('idle again', async () => (await state(p)) === 'idle', 20_000);
const log = async (p: Page) => ((p as any).__seen as string[]).slice();
const wakeRec = (p: Page) => p.evaluate(() => ({ ...(window as any).__wake }));
async function shot(p: Page, name: string) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, name) });
}

before(async () => {
  if (skip) return;
  fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'state', 'state.json'), JSON.stringify({ sessions: { master: { sessionId: '00000000-0000-4000-8000-000000000000', token: TOKEN, configHash: null, turn: null } } }));
  fs.writeFileSync(path.join(HOME, 'state', 'chat.jsonl'), JSON.stringify({ id: 'm-seed', ts: new Date().toISOString(), role: 'assistant', text: 'Good morning. Ask me anything.' }) + '\n');
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0' };
  for (const k of ['UPA_MASTER_HARNESS', 'UPA_MASTER_HARNESS_MODEL', 'UPA_MASTER_MODEL', 'UPA_PASSWORD', 'UPA_SECRETS_FILE', 'UPA_SERVICES_FILE', 'UPA_AGENT_NAME', 'UPA_ASR_URL', 'UPA_TTS_URL', 'UPA_LAUNCHPAD_URL', 'UPA_LAUNCHPAD_TOKEN']) delete env[k];
  server = spawn('node', [path.join(REPO, 'server', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr!.on('data', (d) => (out += d));
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on('data', (d) => ((out += d), String(out).includes('upa: http') && resolve()));
    server!.on('exit', (c) => reject(new Error(`server exited ${c}: ${out}`)));
  });
  const code = out.match(/setup code: ([\w-]+)/)?.[1];
  assert.ok(code, 'the setup code in the log');
  for (const [p, b] of [['/api/one/setup/password', { code, password: PASSWORD }], ['/api/one/brand', { name: 'Asha', org: '' }], ['/api/one/setup/finish', {}]] as const) assert.ok((await call('POST', p, b)).status < 300, p);
  // Voice servers (faked by the routes above), no fallback to this browser's models: nothing to download.
  assert.equal((await call('POST', '/api/one/voice/fallback', { on: false })).status, 200);
  const set = await call('POST', '/api/one/voice', { mode: 'servers', asr: { url: 'http://127.0.0.1:1' }, tts: { url: 'http://127.0.0.1:1' } });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  // Signed in once here; each browser context gets the cookie.
  const login = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ password: PASSWORD }), redirect: 'manual' });
  const set2 = login.headers.get('set-cookie');
  assert.ok(set2, `signed in (${login.status})`);
  cookie = set2.split(';')[0]!;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
});

after(async () => {
  await browser?.close().catch(() => {});
  server?.kill();
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
});

describe('Kriya One on a phone: Send, wake lock, voice-only mode', { skip, concurrency: false }, () => {
  for (const phone of [true, false]) {
    test(`MV3 (${phone ? 'phone' : 'desktop'}): the blue Send sends a take being recorded when the setting is on, not when off`, { timeout: 90_000 }, async () => {
      const { ctx, page } = await context({ phone });
      try {
        // On (the default): the mic starts a take, Send sends it.
        await page.click('#btn-mic');
        await recording(page);
        assert.equal(await page.locator('#send').getAttribute('title'), 'Send the recording');
        await shot(page, `mv3-${phone ? 'phone' : 'desktop'}-recording.png`);
        await page.click('#send');
        await until('the take went to the assistant', async () => (await log(page)).includes(`chat:${HEARD}`), 20_000).catch(async (e) => {
          throw new Error(`${e.message}: ${JSON.stringify(await vs(page, '({ s: v.voice.state, st: v.voice.status, h: v.voice.hint, d: v.voice.detail })'))} ${JSON.stringify(await log(page))}`);
        });
        await idle(page);
        // Off (Settings → Voice): Send leaves the take recording; the mic still sends it.
        await page.evaluate(async () => (await import('/ui/voiceprefs.js' as any)).setSendSendsRecording(false));
        const before = (await log(page)).filter((l) => l.startsWith('chat:')).length;
        await page.click('#btn-mic');
        await recording(page);
        assert.notEqual(await page.locator('#send').getAttribute('title'), 'Send the recording');
        await page.click('#send');
        await sleep(1200);
        assert.equal(await state(page), 'rec', 'still recording: Send didn\'t send it');
        assert.equal((await log(page)).filter((l) => l.startsWith('chat:')).length, before, 'nothing sent');
        await page.click('#btn-mic');
        await until('the mic sent it', async () => (await log(page)).filter((l) => l.startsWith('chat:')).length === before + 1, 20_000);
        await idle(page);
      } finally {
        await ctx.close();
      }
    });
  }

  test('MV3: the setting is in Settings → Voice and saves in this browser', { timeout: 60_000 }, async () => {
    const { ctx, page } = await context({ phone: false });
    try {
      await page.evaluate(async () => (await import('/ui/app/settings-menu.js' as any)).settings('voice'));
      const row = page.locator('dialog.settings [data-set="send-rec"]');
      await row.waitFor();
      assert.equal(await row.locator('[aria-checked="true"]').textContent(), 'On', 'on by default');
      await row.locator('button[data-v="off"]').click();
      assert.equal(await page.evaluate(() => localStorage.getItem('upa.sendSendsRec')), '0');
      assert.equal(await page.locator('dialog.settings [data-set="keep-awake"] [aria-checked="true"]').textContent(), 'In use', 'keep awake: the default');
      await shot(page, 'mv-settings-voice-desktop-light.png');
      await page.keyboard.press('Escape');
    } finally {
      await ctx.close();
    }
  });

  test('MV1: the screen wake lock is asked for while recording and let go after the linger; off: never asked', { timeout: 90_000 }, async () => {
    const { ctx, page } = await context({ phone: true, linger: 1500 });
    try {
      await until('nothing held at rest', async () => (await wakeRec(page)).held === 0);
      const r0 = (await wakeRec(page)).requests;
      await page.click('#btn-mic');
      await recording(page);
      const w1 = await until('asked for while recording', async () => {
        const w = await wakeRec(page);
        return w.held === 1 && w.requests > r0 ? w : null;
      });
      assert.ok(w1.requests >= 1);
      assert.ok((await page.evaluate(() => (window as any).kriyaWake.state().reasons)).includes('rec'));
      await page.evaluate(() => (window as any).kriyaVoice.cancel());
      await idle(page);
      await until('let go after the linger', async () => (await wakeRec(page)).held === 0, 10_000);
      // Off: a take asks for nothing.
      await page.evaluate(async () => (await import('/ui/voiceprefs.js' as any)).setKeepAwake('off'));
      const r1 = (await wakeRec(page)).requests;
      await page.click('#btn-mic');
      await recording(page);
      await sleep(600);
      assert.equal((await wakeRec(page)).requests, r1, 'off: not asked for');
      await page.evaluate(() => (window as any).kriyaVoice.cancel());
      await idle(page);
    } finally {
      await ctx.close();
    }
  });

  test('MV2: voice-only mode on a phone: big button start → send, reply shown and spoken, cancel (× and swipe), back to the full panel', { timeout: 120_000 }, async () => {
    const { ctx, page } = await context({ phone: true });
    try {
      const toggle = page.locator('#btn-voice-only');
      assert.ok(await toggle.isVisible(), 'the switch is in the bar on a phone');
      await shot(page, 'mv2-phone-light-panel.png');
      await toggle.tap();
      const vo = page.locator('#voice-only');
      await until('voice-only mode', () => vo.isVisible());
      assert.equal(await page.evaluate(() => localStorage.getItem('upa.voiceOnly')), '1', 'remembered');
      assert.equal(await vo.getAttribute('data-phase'), 'ready');
      assert.equal(await page.locator('.vom-line').textContent(), '// ready');
      assert.ok(await page.evaluate(() => (document.querySelector('main.layout') as any).inert), 'the panel behind is inert');
      const big = page.locator('.vom-big');
      const box = (await big.boundingBox())!;
      assert.ok(box.width >= 200 && box.height >= 200, `one large button (${box.width}×${box.height})`);
      await shot(page, 'mv2-phone-light-ready.png');

      // Tap: listening; tap again: sent; the reply comes, shown small and spoken.
      await big.tap();
      await recording(page);
      await until('listening', async () => (await vo.getAttribute('data-phase')) === 'listening');
      assert.match((await page.locator('.vom-line').textContent()) ?? '', /^\/\/ listening · 0:0\d$/);
      assert.equal(await page.locator('.vom-hint').textContent(), 'Tap to send');
      assert.equal((await wakeRec(page)).held, 1, 'the screen is kept awake');
      await shot(page, 'mv2-phone-light-listening.png');
      await big.tap();
      await until('the take went to the assistant', async () => (await log(page)).includes(`chat:${HEARD}`), 20_000);
      await idle(page);
      await agent('say', { text: 'You have two meetings today: design review at 11 and a call with Priya at 4.' });
      await until('the reply shown small', async () => /two meetings today/.test((await page.locator('.vom-said').textContent()) ?? ''));
      await until('the reply spoken', async () => (await log(page)).some((l) => l.startsWith('tts:') && /two meetings today/.test(l)), 20_000);
      assert.match((await page.locator('.vom-heard').textContent()) ?? '', new RegExp(`you › ${HEARD}`));
      await until('speaking', async () => (await vo.getAttribute('data-phase')) === 'speaking', 5000).catch(() => null);
      await shot(page, 'mv2-phone-light-reply.png');
      await until('ready again', async () => (await vo.getAttribute('data-phase')) === 'ready', 15_000);

      // Cancel with the ×: nothing is sent.
      const sentBefore = (await log(page)).filter((l) => l.startsWith('chat:')).length;
      await big.tap();
      await recording(page);
      await page.locator('.vom-cancel').tap();
      await idle(page);
      // Cancel with a swipe down on the centre.
      await big.tap();
      await recording(page);
      const c = (await page.locator('.vom-centre').boundingBox())!;
      const cdp = await ctx.newCDPSession(page);
      const x = c.x + c.width / 2;
      const y0 = c.y + 40;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + i * 30 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await idle(page);
      await sleep(800);
      assert.equal((await log(page)).filter((l) => l.startsWith('chat:')).length, sentBefore, 'neither cancelled take was sent');

      // Dark, then back to the full panel; a reload while in it opens it again.
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.evaluate(() => (window as any).TSKit?.setMode?.('dark'));
      await shot(page, 'mv2-phone-dark-ready.png');
      await page.locator('.vom-exit').tap();
      await until('the full panel', async () => !(await vo.isVisible()));
      assert.equal(await page.evaluate(() => (document.querySelector('main.layout') as any).inert), false);
      assert.equal(await page.evaluate(() => localStorage.getItem('upa.voiceOnly')), '0');
      await shot(page, 'mv2-phone-dark-panel.png');
      await page.evaluate(() => localStorage.setItem('upa.voiceOnly', '1'));
      await page.reload();
      await page.waitForSelector('#btn-mic', { state: 'attached' });
      await until('opens in voice-only mode again', () => page.locator('#voice-only').isVisible());
      await page.locator('.vom-exit').tap();
    } finally {
      await ctx.close();
    }
  });

  test('MV2: voice-only mode from the ⋯ menu on a desktop (light and dark)', { timeout: 60_000 }, async () => {
    const { ctx, page } = await context({ phone: false });
    try {
      assert.equal(await page.locator('#btn-voice-only').isVisible(), false, 'no bar switch on a desktop');
      await page.click('#btn-more');
      await page.locator('.lp-menu [data-toggle="voice-only"]').click();
      await until('voice-only mode', () => page.locator('#voice-only').isVisible());
      await shot(page, 'mv2-desktop-light-ready.png');
      await page.emulateMedia({ colorScheme: 'dark' });
      await shot(page, 'mv2-desktop-dark-ready.png');
      await page.click('.vom-big');
      await recording(page);
      await shot(page, 'mv2-desktop-dark-listening.png');
      await page.click('.vom-cancel');
      await idle(page);
      await page.click('.vom-exit');
      await until('the full panel', async () => !(await page.locator('#voice-only').isVisible()));
      await page.click('#btn-more');
      assert.equal(await page.locator('.lp-menu [data-toggle="voice-only"]').getAttribute('aria-checked'), 'false');
      await page.keyboard.press('Escape');
    } finally {
      await ctx.close();
    }
  });

  test('no page errors', () => {
    assert.deepEqual(errors, []);
  });
});
