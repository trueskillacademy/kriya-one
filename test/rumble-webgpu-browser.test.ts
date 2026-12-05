import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { REVISIONS, route, setRoot, UPSTREAM_REPOS } from '../server/voicemodels.ts';
import { tmpDir } from './harness.ts';

// Rumble-2-Flash in the browser for real (0.4.10 V6): headless Chromium on a real GPU (WebGPU), the model (build A,
// ~600 MB) served from a local model folder through the voice model mirror (server/voicemodels.ts LOCAL_SOURCES), the
// voice worker's pipeline (web/voiceworker.js makeRumble + web/rumbleasr.js on ONNX Runtime Web's JSPI build), a few
// real clips heard through web/browservoice.js hear(). Then what happens without the model files: Parakeet 110M hears.
//
// Needs: KRIYA_RUMBLE_DIR (the folder with the model's files), KRIYA_RUMBLE_CLIPS (a folder with clips.json and the
// WAVs), and a Chromium whose WebGPU has a real adapter (WEBGPU_CHROMIUM, else CHROMIUM_PATH; on Linux the headless
// shell with Vulkan). Skips without them: CI has no GPU.

const CHROME = process.env.WEBGPU_CHROMIUM ?? process.env.CHROMIUM_PATH ?? '';
const MODEL = process.env.KRIYA_RUMBLE_DIR ?? '';
const CLIPS = process.env.KRIYA_RUMBLE_CLIPS ?? '';
const REPO = path.resolve(import.meta.dirname, '..');
const skip = !CHROME || !fs.existsSync(CHROME) ? 'no Chromium (WEBGPU_CHROMIUM / CHROMIUM_PATH)' : !MODEL || !fs.existsSync(path.join(MODEL, 'decoder.onnx')) ? 'no model folder (KRIYA_RUMBLE_DIR)' : !CLIPS || !fs.existsSync(path.join(CLIPS, 'clips.json')) ? 'no clips (KRIYA_RUMBLE_CLIPS)' : false;
const FLAGS = ['--enable-unsafe-webgpu', '--enable-features=Vulkan,WebGPU', '--use-angle=vulkan', '--use-vulkan', '--ignore-gpu-blocklist', '--enable-gpu'];
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.tsv': 'text/plain', '.html': 'text/html', '.wav': 'audio/wav' };
const DATA = tmpDir('kriya-rumble-webgpu-');
const EMPTY = path.join(DATA, 'no-models');
const MIRROR = path.join(DATA, 'voice-models');
const RUMBLE = 'rumble-2-flash';

let server: http.Server;
let base = '';
let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const errors: string[] = [];
const was = process.env.KRIYA_MODEL_DIR;
let gpu: { vendor: string; maxBufferSize: number } | null = null;
const results: Record<string, unknown> = {};

before(async () => {
  if (skip) return;
  // The model folder's parent is the local model folder ("rumble-2-flash-web" inside it).
  assert.equal(path.basename(MODEL), 'rumble-2-flash-web');
  process.env.KRIYA_MODEL_DIR = path.dirname(MODEL);
  fs.mkdirSync(EMPTY, { recursive: true });
  setRoot(MIRROR);
  server = http.createServer(async (req, res) => {
    const u = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    if (await route(req, res, u)) return;
    if (u === '/') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta charset="utf-8"><title>rumble</title>');
    const f = u.startsWith('/ui/') ? path.join(REPO, 'web', u.slice(4)) : u.startsWith('/clips/') ? path.join(CLIPS, u.slice(7)) : '';
    if (!f || !(f.startsWith(path.join(REPO, 'web')) || f.startsWith(CLIPS)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { chromium } = await import('playwright-core');
  browser = await chromium.launch({ executablePath: CHROME, args: FLAGS });
  ctx = await browser.newContext();
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${base}/`);
  gpu = await page.evaluate(async () => {
    const lib = await import('/ui/browservoicelib.js' as any);
    const a = await lib.gpuAdapter((navigator as any).gpu);
    return a ? { vendor: a.info?.vendor ?? '', maxBufferSize: a.limits.maxBufferSize } : null;
  });
});
after(async () => {
  await browser?.close();
  server?.close();
  if (was === undefined) delete process.env.KRIYA_MODEL_DIR;
  else process.env.KRIYA_MODEL_DIR = was;
  if (process.env.RUMBLE_RESULTS && Object.keys(results).length) fs.writeFileSync(process.env.RUMBLE_RESULTS, JSON.stringify(results, null, 1));
});

const configure = (p: Page, asr: string) =>
  p.evaluate(async ({ asr, revisions, upstream }) => (await import('/ui/browservoice.js' as any)).configure({ engine: 'browser', browser: { asr, tts: 'kitten-nano', device: 'auto', language: 'en' }, revisions, upstream, keywords: [], mirror: true }), { asr, revisions: REVISIONS, upstream: UPSTREAM_REPOS });

// Word error rate after lower-casing and dropping punctuation (enough to compare with the V6 job's run of the same build).
function wer(ref: string, hyp: string) {
  const w = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);
  const a = w(ref);
  const b = w(hyp);
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]! / Math.max(1, a.length);
}

test('Rumble-2-Flash is offered here and runs as chosen: WebGPU, JSPI, the GPU check\'s tier strong', { skip, timeout: 120_000 }, async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter in this Chromium');
  await configure(page, RUMBLE);
  const r = await page.evaluate(async () => {
    const bv = await import('/ui/browservoice.js' as any);
    const lib = await import('/ui/browservoicelib.js' as any);
    const gflops = await bv.gpuBench();
    const t = await bv.gpuTierHere();
    return { device: (await bv.engine()).device, gflops, jspi: lib.jspiHere(), tier: t.tier, offered: lib.asrOffered('rumble-2-flash', { tier: t }), runs: await bv.asrModel('rumble-2-flash'), auto: await bv.asrModel('auto') };
  });
  results.env = { gpu, ...r };
  assert.equal(r.device, 'webgpu');
  assert.equal(r.jspi, true);
  assert.ok(r.gflops >= 1000, `self-test ${r.gflops} GFLOP/s`);
  assert.equal(r.tier, 'strong', 'the GPU check (0.4.10 G1) rates this GPU strong');
  assert.equal(r.offered, true);
  assert.equal(r.runs, RUMBLE);
  assert.notEqual(r.auto, RUMBLE, 'never "auto"');
});

test('it loads from the local model folder and hears real clips on WebGPU, as the V6 research build did', { skip, timeout: 600_000 }, async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter in this Chromium');
  const clips = JSON.parse(fs.readFileSync(path.join(CLIPS, 'clips.json'), 'utf8')) as { id: string; seconds: number; ref: string; v6Text: string }[];
  await configure(page, RUMBLE);
  const load = await page.evaluate(async () => {
    const bv = await import('/ui/browservoice.js' as any);
    const t0 = performance.now();
    const r = await bv.load('asr', 'rumble-2-flash');
    return { ...r, wallMs: Math.round(performance.now() - t0) };
  });
  results.load = load;
  assert.equal(load.model, RUMBLE);
  assert.equal(load.device, 'webgpu');
  const out: Record<string, unknown>[] = [];
  for (const c of clips) {
    const r = await page.evaluate(async ({ id }) => {
      const bv = await import('/ui/browservoice.js' as any);
      const audio = await bv.decode16k(await (await fetch(`/clips/${id}.wav`)).blob());
      // Twice: the first run of a session compiles its shaders; the second is the speed of a take.
      const first = await bv.hear(audio, { model: 'rumble-2-flash', warm: true });
      const r = await bv.hear(audio, { model: 'rumble-2-flash' });
      return { text: r.text, ms: r.ms, firstMs: first.ms, model: r.model, device: r.device, audioS: audio.length / 16000, fellBack: r.fellBack ?? null };
    }, c);
    const row = { id: c.id, ...r, sPer10s: Math.round((r.ms / 1000 / r.audioS) * 10 * 1000) / 1000, werVsRef: Math.round(wer(c.ref, r.text) * 1000) / 1000, werVsV6: Math.round(wer(c.v6Text, r.text) * 1000) / 1000, v6Text: c.v6Text };
    out.push(row);
    assert.equal(r.model, RUMBLE, c.id);
    assert.equal(r.device, 'webgpu', c.id);
    assert.equal(r.fellBack, null, c.id);
    // The same graphs and pipeline as V6's run on another GB10: the same words, or nearly (a hard name can come out
    // another way: V6's own rumble.js gives the same text as this on this machine, so it is the GPU's rounding).
    assert.ok(row.werVsV6 <= 0.2, `${c.id}: "${r.text}" vs V6 "${c.v6Text}"`);
    assert.ok(row.sPer10s < 5, `${c.id}: ${row.sPer10s} s per 10 s`);
  }
  results.clips = out;
  const med = out.map((r) => r.sPer10s as number).sort((a, b) => a - b)[Math.floor(out.length / 2)];
  results.sPer10sMedian = med;
  // Two takes at once (a preview and the final pass): one ONNX Runtime call at a time, both come back whole.
  const both = await page.evaluate(async (ids) => {
    const bv = await import('/ui/browservoice.js' as any);
    const a = await Promise.all(ids.map(async (id: string) => bv.decode16k(await (await fetch(`/clips/${id}.wav`)).blob())));
    return (await Promise.all(a.map((x: Float32Array) => bv.hear(x, { model: 'rumble-2-flash' })))).map((r: { text: string }) => r.text);
  }, [clips[0]!.id, clips[1]!.id]);
  assert.deepEqual(both, [out[0]!.text, out[1]!.text]);
  assert.deepEqual(errors.filter((e) => !/Failed to load resource/.test(e)), []);
});

test('too slow here: Parakeet 110M runs instead (the hint names it)', { skip, timeout: 60_000 }, async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter in this Chromium');
  const p = await ctx.newPage();
  await p.goto(`${base}/`);
  await configure(p, RUMBLE);
  const r = await p.evaluate(async () => {
    localStorage.setItem('kriya-one.asr-speed', JSON.stringify({ 'rumble-2-flash': 0.9 }));
    const bv = await import('/ui/browservoice.js' as any);
    const lib = await import('/ui/browservoicelib.js' as any);
    return { runs: await bv.asrModel('rumble-2-flash'), hint: lib.slowAsr('rumble-2-flash', bv.measuredSpeeds())?.text ?? '' };
  });
  await p.evaluate(() => localStorage.removeItem('kriya-one.asr-speed'));
  await p.close();
  assert.equal(r.runs, 'parakeet-110m');
  assert.match(r.hint, /switch to Parakeet 110M/);
});

test('without its files (not on this server, not on Hugging Face): the take is heard by Parakeet 110M, and the failure is said in plain words', { skip, timeout: 600_000 }, async (t) => {
  if (!gpu) return t.skip('no WebGPU adapter in this Chromium');
  const hf = await fetch('https://huggingface.co/api/models/mewse/parakeet-tdt_ctc-110m-onnx-int4', { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
  if (!hf) return t.skip('needs Hugging Face for Parakeet 110M');
  process.env.KRIYA_MODEL_DIR = EMPTY;
  // It is hosted (0.4.12): make Hugging Face not have it either, for the server (its upstream, a closed port: Parakeet
  // then comes straight from Hugging Face) and for the browser's direct fallback (its real repo answers 404).
  const upWas = process.env.UPA_VOICE_MODEL_UPSTREAM;
  process.env.UPA_VOICE_MODEL_UPSTREAM = 'http://127.0.0.1:9';
  const c2 = await browser.newContext();
  const asked: string[] = [];
  for (const repo of Object.values(UPSTREAM_REPOS)) await c2.route(`https://huggingface.co/${repo}/**`, (r) => (asked.push(r.request().url()), r.fulfill({ status: 404, body: 'not here' })));
  try {
    const p = await c2.newPage();
    await p.goto(`${base}/`);
    await configure(p, RUMBLE);
    const id = JSON.parse(fs.readFileSync(path.join(CLIPS, 'clips.json'), 'utf8'))[2].id;
    const r = await p.evaluate(async (id) => {
      const bv = await import('/ui/browservoice.js' as any);
      const ve = await import('/ui/voiceerror.js' as any);
      const audio = await bv.decode16k(await (await fetch(`/clips/${id}.wav`)).blob());
      const r = await bv.hear(audio, { model: 'rumble-2-flash' });
      // What the chat says when a take that fell back fails anyway (voiceerror.js): plain words, the engine's behind "details".
      const shown = ve.voiceProblem(Object.assign(new Error(r.fellBack?.text ?? ''), { where: 'browser', half: 'asr', detail: r.fellBack?.detail }));
      return { text: r.text, model: r.model, fellBack: r.fellBack, after: await bv.asrModel('rumble-2-flash'), shown };
    }, id);
    results.fallback = r;
    assert.equal(r.model, 'parakeet-110m');
    assert.equal(r.fellBack.from, RUMBLE);
    assert.equal(r.fellBack.to, 'parakeet-110m');
    assert.equal(r.fellBack.text, 'Rumble-2-Flash stopped working in this browser: Parakeet 110M hears your speech instead');
    assert.doesNotMatch(r.fellBack.text, /HTTP|404|json|onnx/i, 'plain words for people');
    assert.match(r.fellBack.detail, /is not available \(HTTP 404\)/, 'the engine’s words only as detail');
    assert.ok(asked.some((u) => u.includes(`/resolve/${REVISIONS['kriya-local/rumble-2-flash-web']}/`)), 'the browser asked the real repo at the pinned revision');
    assert.doesNotMatch(r.shown.text, /HTTP|404|onnx/i);
    assert.match(r.shown.detail, /is not available/);
    assert.ok(r.text.length > 10, r.text);
    assert.equal(r.after, 'parakeet-110m', 'for the rest of this page');
  } finally {
    await c2.close();
    process.env.KRIYA_MODEL_DIR = path.dirname(MODEL);
    if (upWas === undefined) delete process.env.UPA_VOICE_MODEL_UPSTREAM;
    else process.env.UPA_VOICE_MODEL_UPSTREAM = upWas;
  }
});
