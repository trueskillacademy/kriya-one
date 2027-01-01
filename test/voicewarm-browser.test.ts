import assert from 'node:assert/strict';
import { useClassic } from './welcome.ts';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { ownHome } from './ownhome.ts';

// The in-browser voice is ready before you need it (Kriya One 0.4.4, items U3 / U8 / U2; web/voicestatus.js):
// - setup's Voice step, after "Save and continue", downloads and warms up the models with a real progress bar
//   ("Downloading voice model… 12/96 MB", "Setting up…", "Ready") and then goes on to the last step; "Stop when I stop
//   talking" is off there for a new install;
// - the chat shows "Voice loading… speech recognition ✓ · voice …" then "Voice ready"; opened again, the weights come
//   from Cache Storage (no download), and moving between the app's views starts no new worker;
// - a press while speech recognition is still loading records, says why, and waits for it instead of looking dead;
// - the composer's mic (U7, #btn-mic) and the top bar's voice dot follow it (integration of U8 into U7): loading, with
//   the reason in the mic's tooltip, until speech recognition is ready; the dot blue while loading, green for "Voice
//   ready", never the amber of a problem.
// Headless Chromium has no WebGPU: the default models on WASM (Moonshine base + Kitten nano), the real weights from
// Hugging Face (through the server's mirror). VOICE_WARM_OUT: a folder for the screenshots and timings.json. Skips
// without Chromium or Hugging Face.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const hf = await fetch('https://huggingface.co/api/models/KittenML/kitten-tts-2-nano', { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : !hf ? 'needs Hugging Face for the voice weights' : false;
const ROOT = tmpDir('kriya-voicewarm-');
const HOME = path.join(ROOT, 'agent');
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-voicewarm-${PORT}`;
const PASSWORD = 'voice warm password';
const OUT = process.env.VOICE_WARM_OUT ?? '';
if (OUT) fs.mkdirSync(OUT, { recursive: true });

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];
const timings: Record<string, unknown> = {};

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The composer mic's state and tooltip, and the bar's voice dot (its data-mic, classes and colour). */
const micView = (p: Page) => p.evaluate(() => {
  const m = document.getElementById('btn-mic');
  const d = document.getElementById('voice-status');
  return { mic: m?.dataset.state ?? null, title: m?.getAttribute('title') ?? '', progress: m?.dataset.progress ?? '', dot: d?.dataset.mic ?? null, dotClass: d?.className ?? '', dotBg: d ? getComputedStyle(d).backgroundColor : '', dotShown: d ? getComputedStyle(d).display !== 'none' : false };
});
const AMBER = 'rgb(232, 163, 61)';
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 30_000, every = 100): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const status = (p: Page = page) => p.evaluate(async () => JSON.parse(JSON.stringify((await import('/ui/voicestatus.js' as any)).voiceStatusNow())));
const starts = (p: Page = page) => p.evaluate(async () => (await import('/ui/browservoice.js' as any)).engineStarts() as number);
/** Screenshots in light, dark and a phone's width, then back as it was. */
async function shots(p: Page, name: string, sel?: string) {
  if (!OUT) return;
  const vp = p.viewportSize()!;
  for (const [scheme, size, tag] of [['light', vp, 'light'], ['dark', vp, 'dark'], ['light', { width: 390, height: 844 }, 'mobile'], ['dark', { width: 390, height: 844 }, 'mobile-dark']] as const) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.setViewportSize(size);
    await sleep(120);
    await (sel && tag.startsWith('mobile') === false ? p.locator(sel).first() : p).screenshot({ path: path.join(OUT, `${name}-${tag}.png`) }).catch((e) => console.error(`screenshot ${name}-${tag}: ${e.message}`));
  }
  await p.emulateMedia({ colorScheme: 'light' });
  await p.setViewportSize(vp);
}
/** Take the cached weights of matching files out of this browser (Cache Storage), so they download again. */
const uncache = (p: Page, re: string) =>
  p.evaluate(async (re) => {
    const c = await caches.open('kriya-voice-models');
    let n = 0;
    for (const k of await c.keys()) if (new RegExp(re).test(k.url)) (await c.delete(k), n++);
    return n;
  }, re);

before(async () => {
  if (skip) return;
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
  for (const [p, b] of [['/api/one/setup/password', { code, password: PASSWORD }], ['/api/one/brand', { name: 'Asha', org: '' }]] as const) assert.ok((await call('POST', p, b)).status < 300, p);
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.grantPermissions(['microphone'], { origin: BASE });
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/login`);
  await page.fill('input[type=password]', PASSWORD);
  await page.press('input[type=password]', 'Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
});

after(async () => {
  if (OUT) fs.writeFileSync(path.join(OUT, 'timings.json'), JSON.stringify(timings, null, 2) + '\n');
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.exitCode !== null ? r() : (server!.once('exit', () => r()), server!.kill())));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test('setup, Voice: "Hands-free: send automatically when I stop talking" is off; Save and continue downloads and warms the models with a progress bar, then the last step', { skip, timeout: 600_000 }, async () => {
  await page.goto(`${BASE}/setup`);
  await page.waitForSelector('.card h2'); // the page has drawn (and saved its step) before ours goes in
  await page.evaluate(() => sessionStorage.setItem('kriya-one-step', '3'));
  await page.reload();
  await page.waitForSelector('input[name="voice-mode"][value="browser"]:checked', { state: 'attached' }).catch(async (e) => { console.error((await page.textContent('body'))?.slice(0, 800)); throw e; });
  const autoStop = page.locator('label.choice', { hasText: 'Hands-free: send automatically when I stop talking' }).locator('input[type=checkbox]');
  assert.equal(await autoStop.isChecked(), false, 'off for a new install (U2)');
  const t0 = Date.now();
  await page.click('button[type=submit]:has-text("Save and continue")');
  await page.waitForSelector('[data-voice-warm="card"]');
  // A real download: the line counts the megabytes, the bar moves.
  const line = page.locator('[data-voice-warm="line"]');
  const first = await until('the download line', async () => {
    const t = (await line.textContent()) ?? '';
    return /^Downloading voice model… \d+\/\d+ MB$/.test(t) && Number(t.match(/(\d+)\/(\d+)/)![1]) > 0 ? t : null;
  }, 120_000, 50);
  const width = await page.locator('[data-voice-warm="card"] .qbar i').evaluate((el) => parseFloat((el as HTMLElement).style.width));
  assert.ok(width > 0 && width < 100, `the bar moves: ${width}%`);
  await shots(page, 'setup-downloading');
  assert.equal(await page.locator('[data-voice-warm="skip"]').isVisible(), true, 'Skip is offered');
  // "Setting up…" once the bytes are in, while the models initialise and run once.
  await until('Setting up…', async () => ((await line.textContent()) === 'Setting up…') || ((await line.textContent()) === 'Ready'), 480_000, 50);
  await until('Ready', async () => (await line.textContent()) === 'Ready', 480_000, 100);
  const st = await status();
  await shots(page, 'setup-ready');
  assert.equal(st.phase, 'ready');
  assert.equal(st.cold, true, 'downloaded');
  assert.ok(st.total > 20e6, `the download's size: ${st.total}`);
  timings.coldSetup = { wallMs: Date.now() - t0, readyMs: st.ms, downloadedMB: Math.round(st.total / 1e6), firstLine: first, parts: Object.fromEntries(Object.entries(st.parts).map(([k, p]: [string, any]) => [k, { ms: p.ms, device: p.device, mb: Math.round(p.total / 1e6) }])), steps: st.timings };
  // On to the last step by itself.
  await page.waitForSelector('button:has-text("Open the chat")', { timeout: 10_000 });
  const saved = (await call('GET', '/api/one/state')).body;
  assert.equal(saved.voice.mode, 'browser');
  assert.equal(saved.voice.browser.autoStop, false);
});

test('the chat: "Voice loading…" then "Voice ready", from the cache (no download); views change without a new worker', { skip, timeout: 300_000 }, async () => {
  await page.click('button:has-text("Open the chat")');
  await useClassic(page);
  await page.waitForSelector('#input', { state: 'attached' });
  const t0 = Date.now();
  // The page opens on warm weights: re-initialised from Cache Storage, nothing downloaded.
  const chip = page.locator('#voice-status');
  const seen: string[] = [];
  const dots: string[] = [];
  await until('Voice ready', async () => {
    const t = (await chip.locator('.vs-long').textContent().catch(() => '')) || '';
    if (t && seen.at(-1) !== t) seen.push(t);
    const v = await micView(page);
    if (v.dotShown && dots.at(-1) !== `${t}=${v.dotBg}`) dots.push(`${t}=${v.dotBg}`);
    if (t.startsWith('Voice loading…')) assert.notEqual(v.dotBg, AMBER, `the voice dot isn't amber while loading: ${JSON.stringify(v)}`);
    return t === 'Voice ready';
  }, 240_000, 30);
  // "Voice ready": the dot is green, the composer mic ready.
  const vr = await micView(page);
  assert.equal(vr.mic, 'ready', `the composer mic is ready: ${JSON.stringify(vr)}`);
  assert.equal(vr.dot, 'ready');
  const loadingBg = dots.find((d) => d.startsWith('Voice loading…'))?.split('=').at(-1);
  assert.ok(vr.dotShown && /\bready\b/.test(vr.dotClass) && vr.dotBg !== AMBER && vr.dotBg !== loadingBg, `the voice dot turns the success colour for "Voice ready": ${JSON.stringify(vr)} (${dots.join(' | ')})`);
  const st = await status();
  assert.equal(st.phase, 'ready');
  assert.equal(st.cold, false, 'nothing downloaded on the second open');
  assert.ok(seen.some((t) => t.startsWith('Voice loading…')), `the loading state was shown: ${seen.join(' | ')}`);
  timings.warmChatOpen = { wallMs: Date.now() - t0, readyMs: st.ms, pageMs: await page.evaluate(() => Math.round(performance.now())), steps: st.timings, shown: seen };
  // Hidden a moment after.
  await until('the chip hidden again', () => chip.isHidden(), 6000);
  // Moving between the app's views (Canvas / Chat tabs, Settings, the board) keeps the same worker and models.
  const before = await starts();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#mtab-canvas');
  await page.click('#mtab-chat');
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.click('#btn-voice-opts');
  await sleep(300);
  await page.keyboard.press('Escape');
  await page.locator('#messages').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await sleep(300);
  assert.equal(await starts(), before, 'no new voice worker');
  assert.equal((await status()).phase, 'ready');
  // And the talk button says nothing is pending.
  assert.equal(await page.locator('#btn-talk').getAttribute('data-mic'), 'ready');
});

test('a press while speech recognition is loading records, says why, and waits for it; the status shows "speech recognition ✓ · voice …"', { skip, timeout: 600_000 }, async () => {
  // The speech model's weights out of the cache and held at the network: speech recognition loads, the voice waits.
  const held: Route[] = [];
  let hold = true;
  const gate = async (r: Route) => (hold ? held.push(r) : r.continue());
  await ctx.route(/kitten/i, gate);
  assert.ok((await uncache(page, 'kitten')) > 0, 'the speech model was cached');
  await page.reload();
  await page.waitForSelector('#input', { state: 'attached' });
  const chip = page.locator('#voice-status .vs-long');
  await until('speech recognition ✓ · voice waiting', async () => /^Voice loading… speech recognition ✓ · voice /.test((await chip.textContent()) ?? ''), 240_000, 50);
  await shots(page, 'chat-loading-voice', '.top-actions');
  const t1 = await status();
  timings.reopenAsrOnly = { asrMs: t1.parts.asr.ms, vadMs: t1.parts.vad.ms, steps: t1.timings };
  // Talk is ready (speech recognition is), the chip still loading the voice.
  assert.equal(await page.locator('#btn-talk').getAttribute('data-mic'), 'ready');
  // The composer mic too; the bar's dot still says the voice is loading (blue, not the amber of a problem). The page
  // was just reloaded: the message box's mic is mounted after the Talk button (web/app/boot.js), and on a busy machine
  // a moment later, so it is waited for (it has no state at all until then), not read at once.
  await until('the composer mic mounted', async () => (await micView(page)).mic !== null, 30_000, 50);
  const va = await micView(page);
  assert.equal(va.mic, 'ready', `the composer mic is ready once speech recognition is: ${JSON.stringify(va)}`);
  assert.ok(va.dotShown && /\bloading\b/.test(va.dotClass) && va.dotBg !== AMBER, `the voice dot shows loading: ${JSON.stringify(va)}`);
  hold = false;
  for (const r of held.splice(0)) await r.continue().catch(() => {});
  await until('Voice ready', async () => (await status()).phase === 'ready', 240_000, 100);
  await ctx.unroute(/kitten/i, gate);

  // Now speech recognition itself held: a press records and explains; sent, it waits for speech recognition.
  hold = true;
  await ctx.route(/moonshine/i, gate);
  assert.ok((await uncache(page, 'moonshine')) > 0, 'speech-to-text was cached');
  await page.reload();
  await page.waitForSelector('#input', { state: 'attached' });
  await until('speech recognition loading', async () => (await status()).parts.asr.state !== 'ready' && (await page.locator('#btn-talk').getAttribute('data-mic')) === 'loading', 60_000, 50);
  const title = (await page.locator('#btn-talk').getAttribute('title')) ?? '';
  assert.match(title, /Speech recognition is (still loading|setting up|still setting up)/, 'the Talk button says why');
  // The composer mic shows loading (a ring when the progress is known) and says why; the dot agrees. (Mounted after
  // the Talk button on a reload: waited for, as above; it fails here if it never shows loading.)
  await until('the composer mic showing loading', async () => (await micView(page)).mic === 'loading', 30_000, 50).catch(async (e) => Promise.reject(new Error(`${e.message}: ${JSON.stringify(await micView(page))}`)));
  const vl = await micView(page);
  assert.equal(vl.mic, 'loading', `the composer mic shows loading: ${JSON.stringify(vl)}`);
  assert.match(vl.title, /^Voice is loading(: \d+%)?: Speech recognition is (still loading|setting up|still setting up)/, 'the mic says why');
  assert.equal(vl.dot, 'loading');
  assert.ok(vl.dotShown && vl.dotBg !== AMBER, `the voice dot shows loading: ${JSON.stringify(vl)}`);
  await shots(page, 'chat-loading-asr', '.top-actions');
  await page.keyboard.press('F8');
  await until('recording', async () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'rec'));
  const hint = (await page.locator('#voice-overlay .vo-hint').textContent()) ?? '';
  assert.match(hint, /speech recognition is (still loading \(\d+%\)|setting up|still setting up)/, `the take says it waits: ${hint}`);
  await shots(page, 'chat-press-while-loading');
  await sleep(1200);
  await page.keyboard.press('F8'); // send
  await until('waiting for speech recognition', async () => /^Waiting for speech recognition…/.test((await page.locator('#voice-overlay .vo-status').textContent()) ?? ''), 20_000, 50);
  await shots(page, 'chat-waiting-for-asr');
  hold = false;
  for (const r of held.splice(0)) await r.continue().catch(() => {});
  // Speech recognition arrives and the take is transcribed (the fake mic's tone: likely nothing heard).
  await until('the take done', async () => page.evaluate(async () => (await import('/ui/voice.js' as any)).voice.state === 'idle'), 240_000, 100);
  // Speech recognition is there: the composer mic is back to ready.
  await until('the composer mic ready', async () => (await micView(page)).mic === 'ready', 30_000, 100);
  await ctx.unroute(/moonshine/i, gate);
});

test('no page errors', { skip }, () => assert.deepEqual(errors, []));
