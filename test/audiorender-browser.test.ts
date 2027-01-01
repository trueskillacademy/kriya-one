import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { freePort, tmpDir } from './harness.ts';
import { chooseClassic } from './welcome.ts';
import { ownHome } from './ownhome.ts';

// "Make this an audio file" end to end, in Kriya One (voice in the browser, the default) and headless Chromium,
// which has no WebGPU: the real speech model on WASM (Kitten TTS nano, the fallback), the weights through the
// server's mirror. A ~120-word text (the start of test/fixtures/audio-sample.md: two parts) becomes an MP3 and an
// M4A in Outputs, shown in the chat with a player and a download link; a tab closed mid-render is taken over by the
// next tab from the first missing part; a job with no tab open fails cleanly; Hindi text is refused with the reason.
// AUDIO_SAMPLE_DIR: the whole ~300-word sample instead, and the files copied there (the report's samples). Skips
// without Chromium, ffmpeg, or Hugging Face (the weights).
//
// Slow runners (0.4.5: GitHub's 2-CPU amd64 runner took 389 s for the old ~1,200 words and failed): the texts are
// short, and every wait is scaled to the runner: SLOW from its CPU count (or KRIYA_TEST_SLOW), then to the time a part
// actually took in the first job.

const CHROME = process.env.CHROMIUM_PATH ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const ffmpeg = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const hf = await fetch('https://huggingface.co/api/models/KittenML/kitten-tts-2-nano', { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (CHROMIUM_PATH)' : !ffmpeg ? 'needs ffmpeg' : !hf ? 'needs Hugging Face for the speech weights' : false;
const ROOT = tmpDir('kriya-audiorender-');
const HOME = path.join(ROOT, 'agent');
const SHARED = path.join(ROOT, 'shared');
fs.mkdirSync(SHARED, { recursive: true });
const PORT = await freePort(2);
const BASE = `http://127.0.0.1:${PORT}`;
const SOCKET = `upa-test-audiorender-${PORT}`;
const PASSWORD = 'audio render password';
const FULL = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'audio-sample.md'), 'utf8');
const SAMPLES_OUT = process.env.AUDIO_SAMPLE_DIR ?? '';
const paras = FULL.trim().split(/\n\s*\n/);
// The title and two paragraphs (~120 words, two parts); the resume test: three paragraphs (three parts).
const SAMPLE = SAMPLES_OUT ? FULL : paras.slice(0, 3).join('\n\n');
const RESUME = paras.slice(0, 4).join('\n\n');
const words = (t: string) => t.replace(/^#.*$/gm, '').split(/\s+/).filter(Boolean).length;
// How much slower than a developer's machine this runner is likely to be; then what a part really took (first job).
const SLOW = Number(process.env.KRIYA_TEST_SLOW) || ((os.availableParallelism?.() ?? os.cpus().length) <= 2 ? 3 : (os.availableParallelism?.() ?? os.cpus().length) <= 4 ? 2 : 1);
let partMs = 25_000 * SLOW;
/** A wait for `parts` parts to render: three times what they should take, at least a minute (model loading included). */
const renderWait = (parts: number) => Math.max(60_000, Math.round(partMs * parts * 3) + 30_000 * SLOW);
const TEST_MS = 560_000; // under scripts/test.mjs's 600 s per browser file
// The server's claim on a job: longer than the tab's 5 s heartbeat (web/audiorender.js BEAT_MS) with room for a slow
// runner; 4 s (before 0.4.5) lapsed between heartbeats whenever a part took longer, and the tab made parts again.
const CLAIM_MS = 15_000;

let server: ChildProcess | null = null;
let out = '';
let cookie = '';
let browser: Browser;
const contexts: BrowserContext[] = [];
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
/** As the panel calls it (the session cookie and the panel's token). */
async function call(method: string, p: string, body?: unknown) {
  const token = (await navigate('/setup')).match(/<meta name="upa-panel" content="([\w-]+)">/)?.[1] ?? '';
  const r = await fetch(BASE + p, { method, headers: { ...(cookie ? { cookie } : {}), 'x-upa-panel': token, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v as NonNullable<T>;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const job = async (id: string) => (await call('GET', `/api/audio/jobs/${id}`)).body;
const probe = (f: string) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name,duration:stream=codec_name,sample_rate', '-of', 'json', f], { encoding: 'utf8' }).stdout);

before(async () => {
  if (skip) return;
  chooseClassic(HOME);
  const env: NodeJS.ProcessEnv = { ...process.env, KRIYA_MODE: 'one', UPA_HOME: HOME, ...ownHome(HOME), UPA_SHARED_DIR: SHARED, UPA_FILE_ROOTS: SHARED, UPA_PORT: String(PORT), UPA_CANVAS_PORT: String(PORT + 1), UPA_NO_AGENTS: '1', UPA_TOOLS: 'none', CLAUDE_CONFIG_DIR: path.join(ROOT, 'claude-never'), UPA_TMUX_SOCKET: SOCKET, KRIYA_ONE_HEALTH_MS: '0', UPA_AUDIO_CLAIM_MS: String(CLAIM_MS), UPA_AUDIO_WAIT_MS: '5000', UPA_AUDIO_SWEEP_MS: '500' };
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
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise<void>((r) => (server!.exitCode !== null ? r() : (server!.once('exit', () => r()), server!.kill())));
  spawnSync('tmux', ['-L', SOCKET, 'kill-server']);
  fs.rmSync(ROOT, { recursive: true, force: true });
});

async function panel(): Promise<{ p: Page; ctx: BrowserContext; puts: number[] }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const p = await ctx.newPage();
  const puts: number[] = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('request', (r) => r.method() === 'PUT' && /\/api\/audio\/jobs\/.+\/parts\/(\d+)$/.test(r.url()) && puts.push(Number(r.url().split('/').pop())));
  await p.goto(`${BASE}/login`);
  await p.fill('input[type=password]', PASSWORD);
  await p.press('input[type=password]', 'Enter');
  await p.waitForURL((u) => !u.pathname.startsWith('/login'));
  await p.goto(BASE);
  await p.waitForSelector('#input', { state: 'attached' });
  return { p, ctx, puts };
}
/** Start a job as the panel does (POST /api/audio/jobs with its token), from the page. */
const startIn = (p: Page, body: Record<string, unknown>) =>
  p.evaluate(async (b) => {
    const { panelFetch } = await import('/ui/panelauth.js' as any);
    const r = await panelFetch('/api/audio/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: r.status, body: await r.json() };
  }, body);

test('a ~120-word text → MP3 and M4A with the voice in this browser (WASM), a player and a download link in the chat', { skip, timeout: TEST_MS }, async () => {
  const { p } = await panel();
  // The engine here: no WebGPU in headless Chromium, so Supertonic gives way to Kitten nano on WASM.
  assert.equal(await p.evaluate(async () => (await import('/ui/browservoice.js' as any)).ttsModel()), 'kitten-nano');
  for (const format of ['mp3', 'm4a'] as const) {
    const t0 = Date.now();
    const r = await startIn(p, { text: SAMPLE, format, voice: 'jasper', title: `Why bread rises ${format}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.id;
    assert.equal(r.body.engine, 'browser');
    assert.ok(r.body.parts >= 2, `${r.body.parts} parts`);
    // Progress in the card while it renders, then the player.
    const card = `.msg.card.audio[data-audio="${id}"]`;
    await p.waitForSelector(`${card} progress`, { timeout: renderWait(1) });
    await p.waitForSelector(`${card}.done audio`, { timeout: renderWait(r.body.parts) });
    const ms = Date.now() - t0;
    // The waits after this one follow this runner's real speed (the first job includes loading the model: an upper bound).
    partMs = Math.max(2_000, Math.min(partMs, ms / r.body.parts));
    const j = await job(id);
    assert.equal(j.status, 'done');
    assert.equal(j.done, j.parts);
    assert.equal(path.dirname(j.file), path.join(SHARED, 'Outputs'));
    const pr = probe(j.file);
    assert.equal(pr.streams[0].codec_name, format === 'mp3' ? 'mp3' : 'aac');
    const secs = Number(pr.format.duration);
    const n = words(SAMPLE);
    assert.ok(secs > n * 0.28 && secs < n * 0.65, `${secs} s for ${n} words`);
    // The player plays the file from /files; the link downloads it.
    const src = await p.getAttribute(`${card} audio`, 'src');
    assert.equal(src, `/files?path=${encodeURIComponent(j.file)}`);
    assert.ok(await p.evaluate(async (s) => (await fetch(s!)).ok, src));
    const href = await p.getAttribute(`${card} a.btn`, 'href');
    assert.equal(href, `${src}&download`);
    const dl = await p.evaluate(async (h) => (await fetch(h!)).headers.get('content-disposition'), href);
    assert.match(dl ?? '', new RegExp(`attachment; filename="Why-bread-rises-${format}\\.${format}"`));
    // The card's length as web/app.js fmtSecs writes it ("36 s", "2 min 5 s"; the job's seconds, ±1 s of ffprobe's).
    const shown = (await p.textContent(card))!.match(/ready · (?:(\d+) min )?(\d+) s/);
    assert.ok(shown, 'the length in the card');
    assert.ok(Math.abs(Number(shown[1] ?? 0) * 60 + Number(shown[2]) - secs) <= 1.5, `${shown[0]} for ${secs} s`);
    console.log(`audio file: ${format} ${secs.toFixed(1)} s of speech in ${(ms / 1000).toFixed(1)} s (${r.body.parts} parts, kitten-nano on WASM, voice jasper; SLOW ${SLOW})`);
    if (SAMPLES_OUT) fs.copyFileSync(j.file, path.join(SAMPLES_OUT, `why-bread-rises.${format}`));
  }
  await p.screenshot({ path: path.join(SAMPLES_OUT || ROOT, 'audio-card.png') });
});

test('the tab closes mid-render: the next tab goes on from the first missing part', { skip, timeout: TEST_MS }, async () => {
  const a = await panel();
  const r = await startIn(a.p, { text: RESUME, format: 'mp3', title: 'Resume test' });
  const id = r.body.id;
  const n = r.body.parts;
  assert.ok(n >= 3, `${n} parts`);
  await until('a part made in the first tab', async () => (await job(id)).done >= 1, renderWait(1));
  await a.ctx.close();
  const doneBefore = (await job(id)).done;
  assert.ok(doneBefore < n, 'not finished when the tab closed');
  const b = await panel();
  await b.p.waitForSelector(`.msg.card.audio[data-audio="${id}"].done audio`, { timeout: renderWait(n - doneBefore) });
  assert.ok(b.puts.length <= n - doneBefore + 1, `the second tab made ${b.puts.length} of ${n} parts (the first had ${doneBefore})`);
  assert.ok(Math.min(...b.puts) >= doneBefore - 1, `it started at part ${Math.min(...b.puts)}, not from the beginning`);
  await b.ctx.close();
});

test('no tab open: the job fails cleanly with the reason; Hindi text is refused with a server voice suggested', { skip, timeout: 120_000 }, async () => {
  for (const c of contexts) await c.close().catch(() => {});
  const r = await call('POST', '/api/audio/jobs', { text: 'Nobody is here to render this.', format: 'mp3', title: 'Lonely' });
  assert.equal(r.status, 200);
  const j = await until('failed', async () => ((await job(r.body.id)).status === 'failed' ? job(r.body.id) : null), 30_000);
  assert.match(j.error, /No browser tab was open to render it/);
  const hi = await call('POST', '/api/audio/jobs', { text: 'नमस्ते, आज का मौसम बहुत अच्छा है। हम बाहर चलेंगे।', format: 'mp3' });
  assert.equal(hi.status, 400);
  assert.match(hi.body.error, /speak English only.*Hindi.*text-to-speech server/s);
  // A canvas page (no panel token) can't start one.
  const bare = await fetch(`${BASE}/api/audio/jobs`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x' }) });
  assert.equal(bare.status, 403);
  assert.deepEqual(errors, []);
});
