import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ASR_CHOICES, ASR_MODELS, ASR_SLOW, asrFallsBack, asrFor, asrOffered, betterAsr, fitsHere, gpuCapable, GPU_STRONG_OFFERS, gpuTier, jspiHere, modelFiles, recommendAsr, slowAsr } from '../web/browservoicelib.js';
import { AUTO_ASR, choiceFiles, LOCAL_SOURCES, localModelDir, mirrorView, parseModelPath, REVISIONS, route, setRoot } from '../server/voicemodels.ts';
import { tmpDir } from './harness.ts';

// Rumble-2-Flash as an opt-in speech-to-text model in the browser (0.4.10 V6): the catalogue entry, who is offered it,
// what runs instead when it can't, and the model served from a folder on this server (its files aren't hosted yet).

const RUMBLE = 'rumble-2-flash';
const gb10 = { vendor: 'nvidia', architecture: '', f16: false, maxBufferSize: 2 ** 32 - 4 };
const igpu = { vendor: 'intel', architecture: 'gen-9', f16: true, maxBufferSize: 2 ** 31 };
const m4 = { vendor: 'apple', architecture: 'metal-3', f16: true, maxBufferSize: 2 ** 32 };

test('the catalogue entry: build A (4-bit encoder, 8-bit decoder), ~600 MB, WebGPU only, opt-in, Apache-2.0 with the modification noted', () => {
  const m = ASR_MODELS[RUMBLE];
  assert.ok(m);
  assert.equal(m.label, 'Rumble-2-Flash');
  assert.match(m.note, /best for Indian English/);
  assert.match(m.note, /~600 MB/);
  assert.match(m.note, /strong GPU/);
  assert.equal(m.kind, 'rumble');
  assert.equal(m.needsGpu, 'strict', 'WASM is 5–16 s per 10 s: never run there');
  assert.equal(m.optIn, true);
  assert.equal(m.heavy, true, 'let go of the GPU after ASR_IDLE_MS');
  assert.equal(m.fallback, 'parakeet-110m');
  assert.equal(ASR_MODELS['parakeet-110m']!.fallback, 'moonshine-base');
  assert.match(m.licence ?? '', /^Apache-2\.0 .*Reson8 Rumble-2-Flash.*converted and quantised/);
  assert.deepEqual(modelFiles(m, 'webgpu'), ['prompt_config.json', 'mel_filters.json', 'tokenizer.json', 'embed_scales.f32.bin', 'embed_tokens.int8.bin', 'encoder.onnx', 'decoder.onnx', 'LICENSE', 'README.md']);
  assert.ok(m.mb.webgpu >= 600 && m.mb.webgpu <= 620);
  assert.ok(ASR_CHOICES.some(([id]) => id === RUMBLE), 'a card in Settings → Voice');
  // The Kriya model repo it will be published as: a placeholder until the founder approves hosting.
  assert.equal(m.repo, 'trueskillacademy/rumble-2-flash-web');
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'browservoicelib.js'), 'utf8'), /TODO\(V6 hosting\)[^\n]*rumble-2-flash-web/);
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'MODEL-LICENSES.md'), 'utf8'), /rumble-2-flash-web.*Apache-2\.0/);
});

test('never "auto": not recommended anywhere, not mirrored for "auto", never suggested as "better"', () => {
  const cases = [{ gpu: gb10, gflops: 2300 }, { gpu: gb10, gflops: 2300, ramGb: 128 }, { gpu: m4, gflops: 3000, mac: true }, { gpu: igpu, gflops: 500 }, { gpu: null }, { gpu: gb10, gflops: 2300, language: 'hi' }];
  for (const c of cases) {
    const rec = recommendAsr(c);
    assert.notEqual(rec.id, RUMBLE);
    for (const chosen of Object.keys(ASR_MODELS)) assert.notEqual(betterAsr(chosen, rec)?.id, RUMBLE);
    // Chosen: nothing English is "better" than it (another language: Whisper is, as for every English-only model).
    if (!c.language) assert.equal(betterAsr(RUMBLE, rec), null, 'chosen: nothing is "better" than it');
  }
  assert.ok(!AUTO_ASR.includes(RUMBLE));
  assert.ok(!choiceFiles({ asr: 'auto', tts: 'kitten-nano', device: 'auto' }).some((f) => f.repo === ASR_MODELS[RUMBLE]!.repo));
  assert.ok(choiceFiles({ asr: RUMBLE, tts: 'kitten-nano', device: 'auto' }).some((f) => f.repo === ASR_MODELS[RUMBLE]!.repo && f.file === 'decoder.onnx'));
});

// The recorded adapter profiles of the GPU check (0.4.10 G1): the desk's Intel UHD, NVIDIA GB10, SwiftShader; Apple M4
// and Radeon 780M estimated.
type Profile = { deviceMemory: number; gpu: Record<string, unknown>; gflops: number; sustained: any };
const P: Record<string, Profile> = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'gpu-profiles.json'), 'utf8'));
const tierOf = (k: string, o: Record<string, unknown> = {}) => gpuTier({ gpu: P[k]!.gpu, gflops: P[k]!.gflops, sustained: P[k]!.sustained, deviceMemory: P[k]!.deviceMemory, ...o });
const T = (tier: 'none' | 'weak' | 'mid' | 'strong') => ({ tier, kind: 'discrete', name: 'a GPU', line: '', checked: 'sustained' as const, reasons: [], offers: tier === 'strong' ? [...GPU_STRONG_OFFERS] : [], f16: false });

test('the GPU check names Rumble-2-Flash: GPU_STRONG_OFFERS ids are the opt-in models that need a strong GPU', () => {
  assert.deepEqual(GPU_STRONG_OFFERS, [RUMBLE]);
  for (const id of GPU_STRONG_OFFERS) assert.ok(ASR_MODELS[id]?.optIn && ASR_MODELS[id]?.minTier === 'strong', id);
  for (const [id, m] of Object.entries(ASR_MODELS)) if (m.optIn) assert.ok(GPU_STRONG_OFFERS.includes(id), `${id} is opt-in but the GPU check doesn't offer it`);
});

test('offered only with JSPI and the GPU check\'s tier strong (gpuTier + fitsHere): strong → offered, mid / weak / none → not', () => {
  // The combined gate (0.4.10 integration): setup-gpu's tier, at the catalogue's minTier, plus JSPI.
  for (const tier of ['none', 'weak', 'mid'] as const) {
    assert.equal(gpuCapable(T(tier)), false, tier);
    assert.equal(asrOffered(RUMBLE, { tier: T(tier), jspi: true }), false, tier);
  }
  assert.equal(gpuCapable(T('strong')), true);
  assert.equal(asrOffered(RUMBLE, { tier: T('strong'), jspi: true }), true);
  assert.equal(asrOffered(RUMBLE, { tier: T('strong'), jspi: false }), false, 'no JSPI (Safari, Firefox): its ONNX Runtime build can’t run');
  assert.equal(asrOffered(RUMBLE, { tier: null, jspi: true }), false, 'the GPU not checked yet');
  assert.equal(gpuCapable(T('strong')), fitsHere(T('strong'), { minTier: 'strong' }).ok);
  // Real profiles. NVIDIA GB10 (sustains ~2,300 GFLOP/s; NVIDIA counts as discrete, so its RAM needn't be said):
  // strong → offered.
  const gbT = tierOf('nvidia-gb10', { deviceMemory: 8 });
  assert.equal(gbT.tier, 'strong');
  assert.ok(gbT.offers.includes(RUMBLE));
  assert.equal(asrOffered(RUMBLE, { tier: gbT, jspi: true }), true);
  // Apple M4 (unified memory): strong with 16 GB said → offered; the browser saying only 8 GB: mid → not offered.
  assert.equal(asrOffered(RUMBLE, { tier: tierOf('apple-m4', { ramGb: 16 }), jspi: true }), true);
  const m4Mid = tierOf('apple-m4', { deviceMemory: 8 });
  assert.equal(m4Mid.tier, 'mid');
  assert.equal(asrOffered(RUMBLE, { tier: m4Mid, jspi: true }), false, 'strong needs 16 GB or more known');
  // Radeon 780M (integrated AMD): mid at best → not offered.
  assert.equal(tierOf('amd-780m', { ramGb: 32 }).tier, 'mid');
  assert.equal(asrOffered(RUMBLE, { tier: tierOf('amd-780m', { ramGb: 32 }), jspi: true }), false);
  // The desk's Intel UHD, even with 16 GB said: weak → not offered.
  const desk = tierOf('intel-uhd-i3-1215u', { ramGb: 16 });
  assert.equal(desk.tier, 'weak');
  assert.equal(asrOffered(RUMBLE, { tier: desk, jspi: true }), false);
  // SwiftShader: none.
  assert.equal(asrOffered(RUMBLE, { tier: tierOf('swiftshader', { ramGb: 128 }), jspi: true }), false);
  // A 256 MB buffer limit (the 8-bit decoder doesn't fit): not strong.
  const small = gpuTier({ gpu: { ...P['nvidia-gb10']!.gpu, maxBufferSize: 2 ** 28 }, gflops: P['nvidia-gb10']!.gflops, sustained: P['nvidia-gb10']!.sustained, ramGb: 128 });
  assert.notEqual(small.tier, 'strong');
  assert.equal(asrOffered(RUMBLE, { tier: small, jspi: true }), false);
  // Parakeet 110M slow or failed here: the tier drops to weak, and Rumble-2-Flash goes with it.
  assert.equal(asrOffered(RUMBLE, { tier: tierOf('nvidia-gb10', { ramGb: 128, measured: { 'parakeet-110m': ASR_SLOW + 0.1 } }), jspi: true }), false);
  assert.equal(asrOffered(RUMBLE, { tier: tierOf('nvidia-gb10', { ramGb: 128, failed: { 'parakeet-110m': 'trap' } }), jspi: true }), false);
  // Every other model is offered as before.
  for (const id of Object.keys(ASR_MODELS)) if (id !== RUMBLE) assert.equal(asrOffered(id, { tier: null, jspi: false }), true, id);
  assert.equal(jspiHere({ Suspending: function () {}, promising: () => {} }), true);
  assert.equal(jspiHere({}), false);
  assert.equal(jspiHere(null), false);
});

test('what runs instead: Parakeet 110M without WebGPU (even with the CPU chosen), on a GPU that isn’t capable, or when it ran too slowly here', () => {
  assert.equal(asrFor(RUMBLE, 'webgpu'), RUMBLE);
  assert.equal(asrFor(RUMBLE, 'webgpu', null, false, { capable: true, measured: { [RUMBLE]: 0.06 } }), RUMBLE);
  assert.equal(asrFor(RUMBLE, 'wasm'), 'parakeet-110m');
  assert.equal(asrFor(RUMBLE, 'wasm', null, true), 'parakeet-110m', 'strict: not even when the CPU is chosen');
  assert.equal(asrFor(RUMBLE, 'webgpu', null, false, { capable: false }), 'parakeet-110m');
  assert.equal(asrFor(RUMBLE, 'webgpu', null, false, { measured: { [RUMBLE]: ASR_SLOW + 0.1 } }), 'parakeet-110m', 'too slow here');
  // Other models are unchanged by the new options.
  assert.equal(asrFor('fluid-speech-mini', 'webgpu', null, false, { capable: false, measured: { 'fluid-speech-mini': 2 } }), 'fluid-speech-mini');
  assert.equal(asrFor('fluid-speech-mini', 'wasm', null, true), 'fluid-speech-mini');
  // The slowness hint names its own fallback.
  const s = slowAsr(RUMBLE, { [RUMBLE]: 0.9 });
  assert.equal(s?.id, 'parakeet-110m');
  assert.match(s!.text, /^Rumble-2-Flash takes 0\.9 s per second of speech here: switch to Parakeet 110M/);
});

test('asrFallsBack: any failure of an opt-in model (a missing file, no JSPI, a lost GPU) falls back; others only on a trap or when stuck', () => {
  assert.equal(asrFallsBack(RUMBLE, new Error('Rumble-2-Flash’s files are not on this server')), true);
  assert.equal(asrFallsBack(RUMBLE, new Error('anything')), true);
  assert.equal(asrFallsBack('parakeet-110m', new Error('HTTP 404')), false);
  assert.equal(asrFallsBack('parakeet-110m', new Error('memory access out of bounds')), true);
  assert.equal(asrFallsBack('parakeet-110m', Object.assign(new Error('x'), { stuck: true })), true);
});

// ---------------------------------------------------------------- the local source: the model from a folder on this server

const DATA = tmpDir('kriya-rumble-local-');
const MODELS = path.join(DATA, 'models');
const MIRROR = path.join(DATA, 'voice-models');
let server: http.Server;
let base = '';
const was = process.env.KRIYA_MODEL_DIR;

before(async () => {
  process.env.KRIYA_MODEL_DIR = MODELS;
  setRoot(MIRROR);
  fs.mkdirSync(path.join(MODELS, 'rumble-2-flash-web'), { recursive: true });
  fs.writeFileSync(path.join(MODELS, 'rumble-2-flash-web', 'prompt_config.json'), '{"eos":[1]}');
  fs.writeFileSync(path.join(MODELS, 'rumble-2-flash-web', 'encoder.onnx'), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(DATA, 'secret.txt'), 'no');
  server = http.createServer(async (req, res) => {
    if (!(await route(req, res, decodeURIComponent((req.url ?? '/').split('?')[0]!)))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server?.close();
  if (was === undefined) delete process.env.KRIYA_MODEL_DIR;
  else process.env.KRIYA_MODEL_DIR = was;
});

test('the local source: KRIYA_MODEL_DIR (default <data>/models), folder rumble-2-flash-web; no Hugging Face involved', async () => {
  assert.deepEqual(LOCAL_SOURCES[ASR_MODELS[RUMBLE]!.repo], { dir: 'rumble-2-flash-web', hosted: false });
  assert.equal(localModelDir(), MODELS);
  delete process.env.KRIYA_MODEL_DIR;
  const home = process.env.UPA_HOME;
  process.env.UPA_HOME = '/data-home';
  assert.equal(localModelDir(), path.join('/data-home', 'models'));
  if (home === undefined) delete process.env.UPA_HOME;
  else process.env.UPA_HOME = home;
  process.env.KRIYA_MODEL_DIR = MODELS;
  // Not on Hugging Face yet: no revision to pin, "main" until it is.
  assert.equal(REVISIONS[ASR_MODELS[RUMBLE]!.repo], 'main');
  assert.equal(parseModelPath('/voice-models/trueskillacademy/rumble-2-flash-web/resolve/main/encoder.onnx')?.file, 'encoder.onnx');
  const r = await fetch(`${base}/voice-models/trueskillacademy/rumble-2-flash-web/resolve/main/encoder.onnx`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-voice-mirror'), 'local');
  assert.equal((await r.arrayBuffer()).byteLength, 1000);
  assert.equal((await fetch(`${base}/voice-models/trueskillacademy/rumble-2-flash-web/resolve/main/prompt_config.json`)).headers.get('content-type'), 'application/json');
  // A file the folder doesn't have: 404 (the browser then falls back to Parakeet 110M), never a download.
  const miss = await fetch(`${base}/voice-models/trueskillacademy/rumble-2-flash-web/resolve/main/decoder.onnx`);
  assert.equal(miss.status, 404);
  assert.match(await miss.text(), /not in this server’s model folder/);
  assert.ok(!fs.existsSync(path.join(MIRROR, 'trueskillacademy')), 'nothing written to the mirror');
  // Nothing outside the folder.
  for (const p of ['../secret.txt', '..%2Fsecret.txt', '../../models/rumble-2-flash-web/encoder.onnx']) assert.equal((await fetch(`${base}/voice-models/trueskillacademy/rumble-2-flash-web/resolve/main/${p}`)).status, 404, p);
  // Settings → Voice sees what the folder has.
  const v = mirrorView(null) as { models: Record<string, { have: number; files: number }> };
  assert.equal(v.models[RUMBLE]!.have, 2);
  assert.equal(v.models[RUMBLE]!.files, modelFiles(ASR_MODELS[RUMBLE]!, 'webgpu').length);
});

test('the local source is served even with the mirror turned off (it downloads nothing)', async () => {
  process.env.UPA_VOICE_MIRROR = '0';
  try {
    assert.equal((await fetch(`${base}/voice-models/trueskillacademy/rumble-2-flash-web/resolve/main/encoder.onnx`)).status, 200);
    assert.equal((await fetch(`${base}/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/config.json`)).status, 404);
  } finally {
    delete process.env.UPA_VOICE_MIRROR;
  }
});

test('the voice worker: Rumble on the JSPI build (imported only when it loads), its sessions and runs in the one queue', () => {
  const worker = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'voiceworker.js'), 'utf8');
  const imports = [...worker.matchAll(/import\(['"`]([^'"`]*ort-jspi[^'"`]*)['"`]\)/g)];
  assert.equal(imports.length, 1, 'one dynamic import of the JSPI build');
  assert.ok(!/^import[^\n]*ort-jspi/m.test(worker), 'not a static import: the other models never load it');
  const fn = worker.slice(worker.indexOf('async function makeRumble'), worker.indexOf('const asr = (args)'));
  assert.ok(fn.length > 100, 'makeRumble');
  assert.equal((fn.match(/InferenceSession\.create/g) ?? []).length, 2);
  assert.equal((fn.match(/serial\(\(\) => jort\.InferenceSession\.create/g) ?? []).length, 2, 'both sessions made in the queue');
  assert.match(fn, /release: \(\) => serial\(/, 'released in the queue');
  // Its runs: inside hearAll's serial(() => e.hear(…)) (rumbleHear's own run is the identity, or it would wait on itself).
  assert.match(worker, /texts\.push\(\(await serial\(\(\) => e\.hear\(piece/);
  assert.match(fn, /preferredOutputLocation/, 'the K/V cache stays on the GPU');
  assert.match(fn, /mirrorOnly: m\.hosted === false/, 'not on Hugging Face yet: only this server');
});
