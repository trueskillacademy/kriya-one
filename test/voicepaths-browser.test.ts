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

// The 0.4.11 UX batch together (0411-ux-integrate): the keyboard shortcuts (KB1–KB3) and the phone's voice (MV1–MV3)
// share one set of voice actions (web/app/talk.js startTake / sendTake / cancelTake / toggleTalk, with voiceActions as
// their aliases). In the real panel, headless Chromium, a fake mic, transcription faked. Checks:
//   - voiceActions are the very same functions as the keyboard's; F8, the mic, the blue Send, voice-only mode's big
//     button and its × all start / send / cancel through them (each start reaches onTalkStart, with what pressed it);
//   - Esc cancels a take in voice-only mode too;
//   - the shortcut nudge (KB3) never shows in voice-only mode, nor on a touch screen; it still does on a desktop.
// Skips without Chromium.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : false;
const ROOT = tmpDir('kriya-voicepaths-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-voicepaths-${PORT}`;
const PASSWORD = 'mobile voice password';
const TOKEN = 'voicepaths-test-token';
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

const talkStarts = (p: Page) => p.evaluate(() => (window as any).__starts.slice()) as Promise<string[]>;
const watchStarts = (p: Page) => p.evaluate(async () => {
  const w = window as any;
  w.__starts = [];
  (await import('/ui/app/talk.js' as any)).onTalkStart((via: string) => w.__starts.push(via));
});
const chats = async (p: Page) => (await log(p)).filter((l) => l.startsWith('chat:')).length;
const nudgeOpen = (p: Page) => p.locator('.ks-nudge').count();

describe('one set of voice actions for the keyboard, the mic, Send and voice-only mode', { skip, concurrency: false }, () => {
  test('voiceActions are the keyboard\'s own functions', { timeout: 60_000 }, async () => {
    const { ctx, page } = await context({ phone: false });
    try {
      const same = await page.evaluate(async () => {
        const t = await import('/ui/app/talk.js' as any);
        return { start: t.voiceActions.start === t.startTake, send: t.voiceActions.send === t.sendTake, cancel: t.voiceActions.cancel === t.cancelTake, toggle: t.voiceActions.toggle === t.toggleTalk, window: (window as any).kriyaVoice === t.voiceActions };
      });
      assert.deepEqual(same, { start: true, send: true, cancel: true, toggle: true, window: true });
    } finally {
      await ctx.close();
    }
  });

  test('desktop: F8 starts and the blue Send sends; the mic starts and Esc cancels; F8 starts and F8 sends', { timeout: 120_000 }, async () => {
    const { ctx, page } = await context({ phone: false });
    try {
      await watchStarts(page);
      await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
      let sent = await chats(page);
      await page.keyboard.press('F8');
      await recording(page);
      await page.click('#send');
      await until('Send sent the F8 take', async () => (await chats(page)) === sent + 1, 20_000);
      await idle(page);
      await page.click('#btn-mic');
      await recording(page);
      await page.keyboard.press('Escape');
      await idle(page);
      assert.equal(await chats(page), sent + 1, 'Esc: nothing sent');
      sent = await chats(page);
      await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
      await page.keyboard.press('F8');
      await recording(page);
      await page.keyboard.press('F8');
      await until('F8 sent it', async () => (await chats(page)) === sent + 1, 20_000);
      await idle(page);
      assert.deepEqual(await talkStarts(page), ['keyboard', 'mouse', 'keyboard'], 'every start went through startTake, with what pressed it');
    } finally {
      await ctx.close();
    }
  });

  test('voice-only mode: the big button starts, F8 sends; the big button starts, Esc cancels; F8 starts, the big button sends, × cancels', { timeout: 120_000 }, async () => {
    const { ctx, page } = await context({ phone: false });
    try {
      await watchStarts(page);
      await page.evaluate(async () => (await import('/ui/app/voice-only.js' as any)).setVoiceOnly(true, { save: false }));
      await until('voice-only mode', () => page.locator('#voice-only').isVisible());
      let sent = await chats(page);
      await page.click('.vom-big');
      await recording(page);
      await page.keyboard.press('F8');
      await until('F8 sent the big button\'s take', async () => (await chats(page)) === sent + 1, 20_000);
      await idle(page);
      sent = await chats(page);
      await page.click('.vom-big');
      await recording(page);
      await page.keyboard.press('Escape');
      await idle(page);
      assert.equal(await chats(page), sent, 'Esc cancelled in voice-only mode: nothing sent');
      assert.ok(await page.locator('#voice-only').isVisible(), 'Esc doesn\'t leave voice-only mode');
      await page.keyboard.press('F8');
      await recording(page);
      await page.click('.vom-big');
      await until('the big button sent the F8 take', async () => (await chats(page)) === sent + 1, 20_000);
      await idle(page);
      sent = await chats(page);
      await page.keyboard.press('F8');
      await recording(page);
      await page.click('.vom-cancel');
      await idle(page);
      assert.equal(await chats(page), sent, '× cancelled');
      assert.deepEqual(await talkStarts(page), ['other', 'other', 'keyboard', 'keyboard']);
    } finally {
      await ctx.close();
    }
  });

  test('the nudge: never in voice-only mode, never on a touch screen; on a desktop after three mouse starts (the control)', { timeout: 180_000 }, async () => {
    // Three voice messages each, started with a tap / click and cancelled.
    const three = async (page: Page, start: () => Promise<void>) => {
      for (let i = 0; i < 3; i++) {
        await start();
        await recording(page);
        await page.evaluate(() => (window as any).kriyaVoice.cancel());
        await idle(page);
      }
      await sleep(800);
    };
    // Voice-only mode on a desktop: the big button with the mouse; the panel's own mouse starts counted while it is on.
    {
      const { ctx, page } = await context({ phone: false });
      try {
        await page.evaluate(() => localStorage.removeItem('upa.shortcuts.nudge'));
        await page.evaluate(async () => (await import('/ui/app/voice-only.js' as any)).setVoiceOnly(true, { save: false }));
        await until('voice-only mode', () => page.locator('#voice-only').isVisible());
        await three(page, () => page.click('.vom-big'));
        // Even a mouse start counted by Talk (web/shortcuts.js noteTalkStart) while voice-only mode is on.
        await page.evaluate(async () => {
          const s = await import('/ui/shortcuts.js' as any);
          for (let i = 0; i < 3; i++) s.noteTalkStart('mouse');
        });
        await three(page, () => page.click('.vom-big'));
        assert.equal(await nudgeOpen(page), 0, 'no tip in voice-only mode');
      } finally {
        await ctx.close();
      }
    }
    // A phone (touch): the mic tapped three times.
    {
      const { ctx, page } = await context({ phone: true });
      try {
        await page.evaluate(() => localStorage.removeItem('upa.shortcuts.nudge'));
        await three(page, () => page.tap('#btn-mic'));
        assert.equal(await nudgeOpen(page), 0, 'no tip on a touch screen');
      } finally {
        await ctx.close();
      }
    }
    // The control: a desktop's full panel, the mic clicked three times: the tip shows.
    {
      const { ctx, page } = await context({ phone: false });
      try {
        await page.evaluate(() => localStorage.removeItem('upa.shortcuts.nudge'));
        await three(page, () => page.click('#btn-mic'));
        await until('the tip on a desktop', async () => (await nudgeOpen(page)) > 0, 10_000);
      } finally {
        await ctx.close();
      }
    }
  });

  test('no page errors', () => {
    assert.deepEqual(errors, []);
  });
});
