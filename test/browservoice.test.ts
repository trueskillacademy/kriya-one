import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  appleSilicon,
  ASR_CHOICES,
  asrTrap,
  asrWatchdogMs,
  serialQueue,
  ASR_IDLE_MS,
  ASR_MODELS,
  ASR_SLOW,
  asrFor,
  BASE_ASR,
  betterAsr,
  GPU_MODEST_GFLOPS,
  recommendAsr,
  calibrateMicDb,
  dbfs,
  MIC_DB_MAX,
  MIC_DB_MIN,
  parseMicDb,
  cutPieces,
  DEFAULT_ASR,
  DEFAULT_TTS,
  guessPhonemes,
  modelFiles,
  moonshineMaxTokens,
  numberWords,
  spokenNumbers,
  GPU_SELFTEST_GFLOPS,
  pickDevice,
  pinUrl,
  promptEcho,
  recommend,
  resample,
  slowAsr,
  speakable,
  upstreamUrl,
  splitSentences,
  ttsFor,
  TTS_MODELS,
  VAD_MODEL,
  VadGate,
  wavBytes,
  whisperPromptText,
} from '../web/browservoicelib.js';
import { choiceFiles, parseModelPath, REVISIONS, UPSTREAM_REPOS } from '../server/voicemodels.ts';

// Kriya One's voice in the browser (web/browservoicelib.js: the pure parts; server/voicemodels.ts: the mirror's rules).

test('the defaults: speech-to-text "auto" (the recommended model; Moonshine base the base), Supertonic speaks; the choices in order', () => {
  assert.equal(DEFAULT_ASR, 'auto');
  assert.equal(BASE_ASR, 'moonshine-base');
  assert.equal(DEFAULT_TTS, 'supertonic-3');
  const tiers = (t: Record<string, { tier?: string }>) => Object.entries(t).filter(([, m]) => m.tier).map(([id, m]) => `${m.tier}:${id}`).sort();
  assert.deepEqual(tiers(ASR_MODELS), ['high:parakeet-ultra', 'light:moonshine-base', 'standard:fluid-speech-mini']);
  // English speech-to-text, lightest first (Settings and setup show them so); both Whispers under "More models".
  assert.deepEqual(ASR_CHOICES.map(([id]) => id), ['moonshine-tiny', 'moonshine-base', 'parakeet-110m', 'fluid-speech-mini', 'parakeet-ultra', 'rumble-2-flash']);
  for (const [id] of ASR_CHOICES) assert.ok(ASR_MODELS[id], id);
  for (const id of ['whisper-base', 'whisper-large-v3-turbo']) assert.ok(ASR_MODELS[id] && !ASR_MODELS[id].tier, id);
  assert.deepEqual(tiers(TTS_MODELS), ['high:zonos3-mini', 'light:kitten-nano', 'standard:supertonic-3']);
});

test('every model is mirrored at a pinned revision (and nothing else is)', () => {
  // (Rumble-2-Flash, 0.4.10 V6: served from a folder on this server until it is on Hugging Face: "main" until then.)
  // Bundled models (Paradee Heart v3) ship in-repo and pin optional voices by SHA-256 in PARADEE_VOICE_FILES, not HF REVISIONS.
  for (const m of [...Object.values(ASR_MODELS), ...Object.values(TTS_MODELS), VAD_MODEL]) {
    if ((m as { bundled?: boolean }).bundled) continue;
    assert.match(REVISIONS[m.repo] ?? '', /^[0-9a-f]{40}$/, m.repo);
  }
  const rev = REVISIONS['onnx-community/moonshine-base-ONNX'];
  assert.deepEqual(parseModelPath(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/onnx/encoder_model.onnx`), { repo: 'onnx-community/moonshine-base-ONNX', rev, file: 'onnx/encoder_model.onnx' });
  assert.equal(parseModelPath(`/voice-models/onnx-community/moonshine-base-ONNX/resolve/${rev}/config.json`)?.file, 'config.json');
  assert.equal(parseModelPath('/voice-models/onnx-community/moonshine-base-ONNX/resolve/0123456789012345678901234567890123456789/config.json'), null); // another revision
  assert.equal(parseModelPath('/voice-models/someone/else/resolve/main/model.onnx'), null); // not one of ours
  assert.equal(parseModelPath('/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/../../x'), null);
  assert.equal(parseModelPath('/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/.git/config'), null);
  assert.equal(parseModelPath('/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/a/%2E%2E/x'), null);
  assert.equal(parseModelPath('/voice-models/onnx-community/moonshine-base-ONNX/resolve/main/a//x'), null);
  assert.equal(parseModelPath('/voice-models/Zyphra/ZONOS3-Mini/resolve/main/web/voices/Mandarin%20Chinese/Haoran_zh-energetic_M_1.codes.npy')?.file, 'web/voices/Mandarin Chinese/Haoran_zh-energetic_M_1.codes.npy');
});

test('the files a model needs: by dtype, per device', () => {
  assert.deepEqual(modelFiles(ASR_MODELS['moonshine-base'], 'webgpu').slice(-2), ['onnx/encoder_model.onnx', 'onnx/decoder_model_merged_q4.onnx']);
  assert.deepEqual(modelFiles(ASR_MODELS['moonshine-base'], 'wasm').slice(-2), ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']);
  assert.ok(modelFiles(TTS_MODELS.kokoro, 'wasm').includes('onnx/model_quantized.onnx'));
  assert.ok(modelFiles(TTS_MODELS.kokoro, 'webgpu').includes('voices/af_heart.bin'));
  assert.deepEqual(modelFiles(VAD_MODEL, 'wasm'), ['onnx/model.onnx']);
  const files = choiceFiles({ asr: 'moonshine-tiny', tts: 'kitten-nano', device: 'wasm' });
  assert.ok(files.some((f) => f.repo === 'KittenML/kitten-tts-2-nano' && f.file === 'kitten_tts_2_nano_en.onnx'));
  assert.ok(files.some((f) => f.repo === 'onnx-community/silero-vad'));
  assert.ok(!files.some((f) => f.file.endsWith('_q4.onnx'))); // WASM only: not the WebGPU variant
});

test('Parakeet Ultra and Fluid Speech Mini (0.4.8): their files, what "auto" mirrors, and their fallback without WebGPU', () => {
  assert.deepEqual(modelFiles(ASR_MODELS['parakeet-ultra'], 'webgpu'), ['vocab.txt', 'int4/encoder.onnx', 'int4/encoder.onnx.data', 'fp32/decoder_joint.onnx']);
  assert.ok(modelFiles(ASR_MODELS['fluid-speech-mini'], 'wasm').includes('encoder.onnx.data'));
  assert.ok(modelFiles(ASR_MODELS['fluid-speech-mini'], 'wasm').includes('NOTICE'), 'CC BY 4.0: the attribution goes along');
  // "auto": the server's mirror has every model a browser may pick.
  const files = choiceFiles({ asr: 'auto', tts: 'kitten-nano', device: 'auto' });
  for (const repo of ['mosiah/fluid-speech-mini-onnx-webgpu', 'onnx-community/moonshine-base-ONNX']) assert.ok(files.some((f) => f.repo === repo), repo);
  assert.ok(!files.some((f) => f.repo.startsWith('ryusei-46/')), 'Parakeet Ultra is never "auto": not mirrored for it');
  assert.ok(choiceFiles({ asr: 'parakeet-ultra', tts: 'kitten-nano', device: 'auto' }).some((f) => f.repo.startsWith('ryusei-46/')));
  assert.ok(!choiceFiles({ asr: 'fluid-speech-mini', tts: 'kitten-nano', device: 'auto' }).some((f) => f.repo.startsWith('ryusei-46/')));
  // What runs: 'auto' is the recommendation; a WebGPU model on a browser without it gives way to Moonshine base.
  assert.equal(asrFor('auto', 'webgpu', 'parakeet-ultra'), 'parakeet-ultra');
  assert.equal(asrFor('auto', 'wasm', null), 'moonshine-base');
  assert.equal(asrFor('parakeet-ultra', 'wasm'), 'moonshine-base');
  assert.equal(asrFor('fluid-speech-mini', 'webgpu'), 'fluid-speech-mini');
  assert.equal(asrFor('fluid-speech-mini', 'wasm', null, true), 'fluid-speech-mini'); // the CPU chosen in Settings: as chosen
  assert.equal(asrFor('auto', 'wasm', 'moonshine-base', true), 'moonshine-base');
  assert.equal(asrFor('whisper-base', 'wasm'), 'whisper-base');
  assert.equal(asrFor('gone-model', 'webgpu'), 'moonshine-base');
});

test('speech-to-text "Recommended for this computer" (0.4.9 V5; 0.4.10 G1 the GPU tier): Parakeet 110M on a PC whose GPU is mid or strong, else Moonshine base; Fluid Speech Mini on a Mac; never Parakeet Ultra', () => {
  const gb10 = { vendor: 'nvidia', architecture: '', f16: false, maxBufferSize: 2 ** 32 - 4 };
  const igpu = { vendor: 'intel', architecture: 'gen-9', f16: true, maxBufferSize: 2 ** 31 };
  const sw = { vendor: 'google', architecture: 'swiftshader', f16: false, maxBufferSize: 2 ** 30 };
  const m3 = { vendor: 'apple', architecture: 'metal-3', f16: true, maxBufferSize: 2 ** 32 };
  const rec = (o: Parameters<typeof recommendAsr>[0]) => recommendAsr(o).id;
  assert.equal(rec({ gpu: null }), 'moonshine-base');
  assert.equal(rec({ gpu: sw, gflops: 2 }), 'moonshine-base'); // software WebGPU: no GPU
  // Not a Mac (0.4.9 V5): Parakeet 110M when the GPU passes the self-test (Fluid Speech Mini and Parakeet Ultra stay
  // opt-in); Moonshine base when the self-test failed (null) or found a software GPU.
  assert.equal(rec({ gpu: gb10, gflops: 2300 }), 'parakeet-110m');
  assert.equal(rec({ gpu: gb10, gflops: 2300, ramGb: 64 }), 'parakeet-110m');
  // 0.4.10 (G1): an older integrated Intel GPU is weak whatever its quick self-test says (the desk's UHD passed it
  // and could not carry what it was offered); a newer integrated one (xe-lpg) or a discrete one passes at 250 GFLOP/s.
  assert.equal(rec({ gpu: igpu, gflops: GPU_MODEST_GFLOPS }), 'moonshine-base');
  assert.equal(rec({ gpu: igpu, gflops: GPU_SELFTEST_GFLOPS }), 'moonshine-base');
  assert.equal(rec({ gpu: { ...igpu, architecture: 'xe-lpg' }, gflops: GPU_MODEST_GFLOPS }), 'parakeet-110m');
  assert.equal(rec({ gpu: { vendor: 'amd', architecture: 'rdna-2', f16: true, maxBufferSize: 2 ** 31 }, gflops: GPU_MODEST_GFLOPS }), 'parakeet-110m');
  assert.equal(rec({ gpu: { ...igpu, architecture: 'xe-lpg' }, gflops: GPU_SELFTEST_GFLOPS - 1 }), 'moonshine-base');
  assert.equal(rec({ gpu: igpu, gflops: null }), 'moonshine-base', 'the self-test failed: Moonshine base');
  assert.match(recommendAsr({ gpu: gb10, gflops: 2300 }).why, /accurate/);
  assert.match(recommendAsr({ gpu: igpu, gflops: null }).why, /self-test/);
  // Slow here, or broke here: Moonshine base.
  assert.equal(rec({ gpu: gb10, gflops: 2300, measured: { 'parakeet-110m': ASR_SLOW + 0.1 } }), 'moonshine-base');
  assert.equal(rec({ gpu: gb10, gflops: 2300, failed: { 'parakeet-110m': { at: 1 } } }), 'moonshine-base');
  // A Mac with Apple silicon: Fluid Speech Mini, unless it ran slower than half real time here; never Parakeet Ultra.
  assert.equal(rec({ gpu: m3, gflops: 2000, mac: true }), 'fluid-speech-mini');
  assert.equal(rec({ gpu: m3, gflops: null, mac: true }), 'fluid-speech-mini');
  assert.equal(rec({ gpu: m3, gflops: 2000, mac: true, measured: { 'fluid-speech-mini': ASR_SLOW + 0.1 } }), 'moonshine-base');
  assert.equal(rec({ gpu: m3, gflops: 2000, mac: true, measured: { 'fluid-speech-mini': 0.05 } }), 'fluid-speech-mini');
  assert.equal(rec({ gpu: null, mac: true }), 'moonshine-base'); // no WebGPU (an old Safari)
  for (const o of [{ gpu: gb10, gflops: 2300 }, { gpu: m3, gflops: 5000, mac: true, ramGb: 64 }, { gpu: m3, gflops: 5000, mac: true, measured: { 'parakeet-ultra': 0.01 } }]) assert.notEqual(rec(o), 'parakeet-ultra');
  // Not English: Whisper (large on a GPU that carries it, else base), on a Mac as anywhere.
  assert.equal(rec({ gpu: gb10, gflops: 2300, language: 'hi' }), 'whisper-large-v3-turbo');
  assert.equal(rec({ gpu: m3, gflops: 2000, language: 'hi', mac: true }), 'whisper-large-v3-turbo');
  assert.equal(rec({ gpu: igpu, gflops: 500, language: 'kn', ramGb: 8 }), 'whisper-base');
  assert.equal(rec({ gpu: null, language: 'ta' }), 'whisper-base');
});

test('one ONNX Runtime call at a time (0.4.9, the Mac "memory access out of bounds"): serialQueue runs fns in order, never two at once, and goes on after a failure', async () => {
  const serial = serialQueue();
  let running = 0;
  let most = 0;
  const order: string[] = [];
  const job = (name: string, ms: number, fail = false) =>
    serial(async () => {
      running++;
      most = Math.max(most, running);
      order.push(`${name}+`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}-`);
      running--;
      if (fail) throw new Error(`${name} failed`);
      return name;
    });
  // A preview still running when the final pass and another preview arrive (web/voice.js), one of them failing.
  const results = await Promise.allSettled([job('preview', 30), job('final', 5, true), job('next', 1), serial(() => 'sync')]);
  assert.equal(most, 1, 'never two at once');
  assert.deepEqual(order, ['preview+', 'preview-', 'final+', 'final-', 'next+', 'next-']);
  assert.deepEqual(results.map((r) => (r.status === 'fulfilled' ? r.value : (r.reason as Error).message)), ['preview', 'final failed', 'next', 'sync']);
});

test('the voice worker queues everything that enters ONNX Runtime: every session made, every run, every release', () => {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'web', 'voiceworker.js'), 'utf8');
  assert.match(src, /const serial = serialQueue\(\);/);
  // Every direct InferenceSession.create on the shared ort (Kitten's own ONNX Runtime, kort, is a separate instance).
  const creates = [...src.matchAll(/(\w+)\.InferenceSession\.create\(/g)].filter((m) => m[1] === 'ort');
  assert.ok(creates.length >= 2);
  for (const m of creates) assert.match(src.slice(Math.max(0, m.index! - 20), m.index), /serial\(\(\) => $/, `queued: ${src.slice(m.index!, m.index! + 60)}`);
  assert.match(src, /await serial\(\(\) => e\.hear\(piece/, 'each piece of a take is heard in the queue');
  assert.match(src, /await serial\(\(\) => e\.say\(/, 'each reply line is spoken in the queue');
  assert.match(src, /await serial\(\(\) => e\.warm\?\.\(\)\)/, 'the speech model warms up in the queue');
  assert.match(src, /serial\(\(\) => v\.p\(frame\)\)/, 'the VAD runs in the queue');
  assert.doesNotMatch(src.replace(/serial\(\(\) => (e\.hear|e\.say|e\.warm|v\.p)/g, ''), /await (e\.hear|e\.say|e\.warm|v\.p)\(/, 'no run outside the queue');
});

test('asrTrap: the errors after which the worker starts again (a WebAssembly trap, ONNX Runtime failing), not ordinary ones', () => {
  for (const m of ['memory access out of bounds', 'RuntimeError: unreachable', 'Aborted(). Build with -sASSERTIONS for more info.', 'failed to call OrtRun(). ERROR_CODE: 1', 'table index is out of bounds']) assert.equal(asrTrap(new Error(m)), true, m);
  for (const m of ['unknown speech-to-text model x', 'Fluid Speech Mini needs WebGPU', 'the voice engine restarted', 'HTTP 404']) assert.equal(asrTrap(new Error(m)), false, m);
  assert.equal(asrTrap('memory access out of bounds'), true);
});

test('asrWatchdogMs: a stuck take is noticed, but never before a slow first set-up (minutes) or a long take on a slow CPU', () => {
  assert.ok(asrWatchdogMs(0) >= 180_000, 'set-up on a Mac took about two minutes in 0.4.8');
  assert.ok(asrWatchdogMs(0) <= 300_000, 'but not forever');
  assert.ok(asrWatchdogMs(120) > asrWatchdogMs(0) + 120 * 2000, 'half real time on a slow CPU fits');
});

test('recommendAsr: a model that broke in this browser (failed) is not recommended there again', () => {
  const mac = { gpu: { vendor: 'apple', architecture: 'metal-3', f16: true, maxBufferSize: 2 ** 32 }, mac: true };
  assert.equal(recommendAsr(mac).id, 'fluid-speech-mini');
  const r = recommendAsr({ ...mac, failed: { 'fluid-speech-mini': { at: 1, error: 'memory access out of bounds' } } });
  assert.equal(r.id, 'moonshine-base');
  assert.match(r.why, /failed in this browser/);
  assert.equal(recommendAsr({ ...mac, failed: { 'parakeet-ultra': { at: 1 } } }).id, 'fluid-speech-mini', 'another model failing changes nothing');
});

test('appleSilicon: macOS and an Apple WebGPU adapter', () => {
  const apple = { vendor: 'apple', architecture: 'metal-3' };
  assert.equal(appleSilicon({ platform: 'macOS', gpu: apple }), true); // navigator.userAgentData.platform
  assert.equal(appleSilicon({ platform: 'MacIntel', gpu: apple }), true); // navigator.platform (Apple silicon says it too)
  assert.equal(appleSilicon({ platform: 'MacIntel', gpu: { vendor: 'intel' } }), false); // an Intel Mac
  assert.equal(appleSilicon({ platform: 'macOS', gpu: null }), false);
  assert.equal(appleSilicon({ platform: 'Windows', gpu: apple }), false);
  assert.equal(appleSilicon({ platform: 'Linux x86_64', gpu: { vendor: 'nvidia' } }), false);
  assert.equal(appleSilicon(), false);
});

test('betterAsr: only for a model chosen by hand, only what is recommended (never Parakeet Ultra; Fluid Speech Mini on a Mac)', () => {
  const gb10 = { vendor: 'nvidia', architecture: '', f16: false, maxBufferSize: 2 ** 32 - 4 };
  const m3 = { vendor: 'apple', architecture: 'metal-3', f16: true, maxBufferSize: 2 ** 32 };
  // Not a Mac: Parakeet 110M is recommended (0.4.9 V5); the heavier models are never suggested. A user who chose
  // Moonshine keeps it: only a hint says Parakeet 110M is better here.
  const pc = recommendAsr({ gpu: gb10, gflops: 2300 });
  assert.equal(betterAsr('moonshine-tiny', pc)?.id, 'parakeet-110m');
  assert.equal(betterAsr('moonshine-base', pc)?.id, 'parakeet-110m');
  assert.equal(betterAsr('parakeet-110m', pc), null);
  assert.equal(betterAsr('moonshine-base', recommendAsr({ gpu: gb10, gflops: null })), null);
  assert.equal(betterAsr('fluid-speech-mini', pc), null);
  assert.equal(betterAsr('parakeet-ultra', pc), null); // never "better" to go down
  assert.equal(betterAsr('auto', pc), null);
  // A Mac: at most Fluid Speech Mini.
  const mac = recommendAsr({ gpu: m3, gflops: 2000, mac: true });
  assert.equal(betterAsr('moonshine-base', mac)?.id, 'fluid-speech-mini');
  assert.equal(betterAsr('moonshine-tiny', mac)?.id, 'fluid-speech-mini');
  assert.equal(betterAsr('fluid-speech-mini', mac), null);
  assert.equal(betterAsr('parakeet-ultra', mac), null);
  assert.equal(betterAsr('moonshine-base', { id: 'parakeet-ultra', why: '' }), null); // never suggested, whatever says so
  for (const r of [pc, mac]) for (const c of Object.keys(ASR_MODELS)) assert.notEqual(betterAsr(c, r)?.id, 'parakeet-ultra');
  // Not English: Whisper, as before.
  assert.equal(betterAsr('moonshine-base', recommendAsr({ gpu: gb10, gflops: 2300, language: 'hi' }))?.id, 'whisper-large-v3-turbo');
  assert.equal(betterAsr('whisper-large-v3-turbo', recommendAsr({ gpu: null, language: 'hi' })), null);
});

test('slowAsr: a heavy model slower than half real time here, or stalled, gets the hint to switch to Moonshine base', () => {
  assert.equal(slowAsr('parakeet-ultra', {}), null);
  assert.equal(slowAsr('parakeet-ultra', { 'parakeet-ultra': 0.3 }), null);
  assert.equal(slowAsr('parakeet-ultra', { 'parakeet-ultra': 0.8 })?.id, 'moonshine-base');
  assert.match(slowAsr('parakeet-ultra', { 'parakeet-ultra': 0.8 })!.text, /^Parakeet Ultra takes 0\.8 s per second of speech here: switch to Moonshine base/);
  assert.match(slowAsr('fluid-speech-mini', {}, { 'fluid-speech-mini': 1 })!.text, /stalled here/);
  assert.equal(slowAsr('moonshine-base', { 'moonshine-base': 2 }), null); // not a heavy one: nothing lighter to go to
  assert.equal(slowAsr('whisper-large-v3-turbo', { 'whisper-large-v3-turbo': 2 }), null);
  assert.deepEqual(Object.entries(ASR_MODELS).filter(([, m]) => m.heavy).map(([id]) => id).sort(), ['fluid-speech-mini', 'parakeet-ultra', 'rumble-2-flash']);
  assert.ok(ASR_IDLE_MS >= 60_000 && ASR_IDLE_MS <= 5 * 60_000);
});

test('pinUrl: "main" becomes the pinned revision, other URLs stay', () => {
  const revs = { 'a/b': 'abc123' };
  assert.equal(pinUrl('https://huggingface.co/a/b/resolve/main/onnx/x.onnx', revs), 'https://huggingface.co/a/b/resolve/abc123/onnx/x.onnx');
  assert.equal(pinUrl('https://huggingface.co/c/d/resolve/main/x.json', revs), 'https://huggingface.co/c/d/resolve/main/x.json');
  assert.equal(pinUrl('https://example.com/a/b/resolve/main/x', revs), 'https://example.com/a/b/resolve/main/x');
});

test('upstreamUrl: a repo Kriya names its own way → the Hugging Face repo that has it (pinned first), other URLs stay', () => {
  const ups = { 'kriya-local/m': 'org-x/m-web' };
  const pinned = pinUrl('https://huggingface.co/kriya-local/m/resolve/main/encoder.onnx', { 'kriya-local/m': 'abc123' });
  assert.equal(upstreamUrl(pinned, ups), 'https://huggingface.co/org-x/m-web/resolve/abc123/encoder.onnx');
  assert.equal(upstreamUrl('https://huggingface.co/a/b/resolve/main/x.json', ups), 'https://huggingface.co/a/b/resolve/main/x.json');
  assert.equal(upstreamUrl('https://example.com/kriya-local/m/resolve/main/x', ups), 'https://example.com/kriya-local/m/resolve/main/x');
  assert.equal(upstreamUrl('https://huggingface.co/kriya-local/m/resolve/main/x', undefined as never), 'https://huggingface.co/kriya-local/m/resolve/main/x');
  // Every mapped repo is one the server serves (pinned), and maps to another name.
  for (const [k, v] of Object.entries(UPSTREAM_REPOS)) assert.ok(REVISIONS[k] && v !== k && /^[\w.-]+\/[\w.-]+$/.test(v), k);
});

test('the device: WebGPU on a real GPU, WASM otherwise (a software adapter too)', () => {
  assert.equal(pickDevice('auto', { vendor: 'intel', architecture: 'gen-12lp' }), 'webgpu');
  assert.equal(pickDevice('auto', { vendor: 'google', architecture: 'swiftshader' }), 'wasm');
  assert.equal(pickDevice('auto', null), 'wasm');
  assert.equal(pickDevice('wasm', { vendor: 'nvidia', architecture: 'ampere' }), 'wasm');
  assert.equal(ttsFor('supertonic-3', 'wasm'), 'kitten-nano');
  assert.equal(ttsFor('zonos3-mini', 'wasm'), 'kitten-nano');
  assert.equal(ttsFor('supertonic-3', 'webgpu'), 'supertonic-3');
  assert.equal(ttsFor('kokoro', 'wasm'), 'kokoro');
  assert.equal(ttsFor('nope', 'webgpu'), DEFAULT_TTS);
});

test('"Recommended for this computer": the RAM the user picks refines what the browser says', () => {
  const nvidia = { vendor: 'nvidia', architecture: 'ada', f16: true, maxBufferSize: 2 ** 32 };
  const intel = { vendor: 'intel', architecture: 'gen-12lp', f16: true, maxBufferSize: 2 ** 32 - 4 };
  assert.equal(recommend({ gpu: nvidia, deviceMemory: 8, ramGb: null }).tier, 'high');
  assert.equal(recommend({ gpu: nvidia, deviceMemory: 8, ramGb: 8 }).tier, 'standard');
  assert.equal(recommend({ gpu: intel, deviceMemory: 8, ramGb: null }).tier, 'standard'); // the desk: an iGPU, 11 GB
  assert.equal(recommend({ gpu: intel, deviceMemory: 8, ramGb: 16 }).tier, 'standard');
  assert.equal(recommend({ gpu: intel, deviceMemory: 8, ramGb: 32 }).tier, 'high');
  assert.equal(recommend({ gpu: null, deviceMemory: 4, ramGb: null }).tier, 'light');
  assert.equal(recommend({ gpu: null, deviceMemory: 8, ramGb: 64 }).tier, 'standard'); // no GPU: never high
  assert.equal(recommend({ gpu: { vendor: 'google', architecture: 'swiftshader', f16: false }, deviceMemory: 8, ramGb: 32 }).tier, 'standard');
});

test('replies are cut into sentences: short ones joined, abbreviations and decimals kept whole', () => {
  assert.deepEqual(splitSentences('Good morning! Your meeting with Bright Path Academy starts at ten thirty. I have sent Manish the Dropbox link.'), ['Good morning! Your meeting with Bright Path Academy starts at ten thirty.', 'I have sent Manish the Dropbox link.']);
  assert.deepEqual(splitSentences('Dr. Rao paid 3.5 lakh. It is done.', { minChars: 5 }), ['Dr. Rao paid 3.5 lakh.', 'It is done.']);
  assert.deepEqual(splitSentences(''), []);
  const long = splitSentences(`${'word, '.repeat(80)}end.`);
  assert.ok(long.length > 1 && long.every((s) => s.length <= 260));
});

test('speakable: numbers, times, money and percentages in words', () => {
  assert.equal(speakable('Your meeting starts at 10:30.'), 'Your meeting starts at ten thirty.');
  assert.equal(speakable('At 9:05 pm'), 'At nine oh five p m');
  assert.equal(speakable('Revenue grew by 12%, to ₹2,500 on the 3rd.'), 'Revenue grew by twelve percent, to two thousand five hundred rupees on the third.');
  assert.equal(speakable('$5m raised, 4.5 stars'), 'five million dollars raised, four point five stars');
  assert.equal(speakable('Call 9876543210'), 'Call nine eight seven six five four three two one zero');
  assert.equal(numberWords(1234), 'one thousand two hundred thirty-four');
  assert.equal(numberWords(21), 'twenty-one');
});

test('names Kitten has no entry for: spelt when an acronym, else letter rules', () => {
  assert.equal(guessPhonemes('Kriya'), 'kɹˈijə');
  assert.equal(guessPhonemes('TSV', (c) => `<${c}>`), '<t> <s> <v>');
  assert.match(guessPhonemes('Manish'), /ʃ$/);
});

test('long takes are cut at pauses, never longer than the model hears', () => {
  const rate = 16000;
  const a = new Float32Array(rate * 50).map((_, i) => Math.sin(i / 5) * 0.5);
  for (let i = rate * 15; i < rate * 15.5; i++) a[i] = 0; // a pause at 15 s
  const cuts = cutPieces(a, rate, 20);
  assert.equal(cuts[0], 0);
  assert.equal(cuts.at(-1), a.length);
  for (let i = 1; i < cuts.length; i++) assert.ok(cuts[i]! - cuts[i - 1]! <= 20 * rate);
  assert.ok(Math.abs(cuts[1]! - rate * 15.25) < rate * 0.3, `cut at the pause, not ${cuts[1]! / rate}`);
  assert.deepEqual(cutPieces(new Float32Array(100), rate, 20), [0, 100]);
  assert.equal(moonshineMaxTokens(16000 * 10), 80);
});

test('Whisper prompt: the words, deduplicated and bounded; an echo of it is dropped', () => {
  assert.equal(whisperPromptText(['Kriya', 'Manish', 'kriya', ' Bright Path Academy ']), 'Kriya, Manish, Bright Path Academy.');
  assert.equal(whisperPromptText([]), '');
  assert.ok(whisperPromptText(Array.from({ length: 200 }, (_, i) => `Name${i}`)).length <= 362);
  assert.equal(promptEcho('Kriya, Manish.', 'Kriya, Manish, Bright Path Academy.'), true);
  assert.equal(promptEcho('Send it to Manish', 'Kriya, Manish.'), false);
});

test('the VAD gate: a turn starts on speech and ends after the pause', () => {
  const g = new VadGate({ silenceMs: 320, minSpeechMs: 96, startFrames: 2 });
  const seq = [0.1, 0.9, 0.9, 0.8, 0.9, 0.6, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1];
  const ev = seq.map((p) => g.step(p)).map((e, i) => (e ? `${e}@${i}` : null)).filter(Boolean);
  assert.deepEqual(ev, ['start@2', 'end@15']);
  // A blip is not a turn; a short pause inside speech doesn't end it.
  const h = new VadGate({ silenceMs: 320, startFrames: 3 });
  assert.deepEqual([0.9, 0.1, 0.9, 0.1].map((p) => h.step(p)), [null, null, null, null]);
});

// Settings → Voice & speech → "Minimum mic level to start listening": synthetic 16 kHz audio in 512-sample frames (the
// VAD's), with a VAD that is fooled by the noise (p 0.9 throughout), as low steady background noise can.
const FRAME = 512;
function noise(frames: number, amp: number, seed = 1) {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  return Array.from({ length: frames }, () => Float32Array.from({ length: FRAME }, () => amp * rnd()));
}
function speech(frames: number, amp: number) {
  // A voiced sound: 180 Hz with harmonics, its loudness moving like syllables.
  return Array.from({ length: frames }, (_, f) => Float32Array.from({ length: FRAME }, (_, i) => {
    const t = (f * FRAME + i) / 16000;
    return amp * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) * (Math.sin(2 * Math.PI * 180 * t) + 0.5 * Math.sin(2 * Math.PI * 360 * t) + 0.25 * Math.sin(2 * Math.PI * 540 * t)) / 1.75;
  }));
}
const run = (g: InstanceType<typeof VadGate>, frames: Float32Array[], p = 0.9) => frames.map((f) => g.step(p, dbfs(f))).map((e, i) => (e ? `${e}@${i}` : null)).filter(Boolean);

test('the mic level: dBFS of a frame', () => {
  assert.equal(dbfs(new Float32Array(FRAME)), -100);
  const sine = Float32Array.from({ length: 16000 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / 16000));
  assert.ok(Math.abs(dbfs(sine) - -3.01) < 0.05, `full-scale sine ${dbfs(sine)}`);
  const quiet = noise(20, 0.002).map(dbfs);
  const loud = speech(20, 0.12).map(dbfs);
  assert.ok(Math.max(...quiet) < -55, `quiet noise ${Math.max(...quiet)}`);
  assert.ok(Math.min(...loud) > -40 && Math.max(...loud) > -30, `speech ${Math.min(...loud)} … ${Math.max(...loud)}`);
});

test('the mic level gate: quiet noise below the threshold never starts a take; louder speech does, after the hold', () => {
  // Off (the default): the behaviour before, the noise the VAD hears as speech starts a take after 3 frames.
  assert.deepEqual(run(new VadGate(), noise(40, 0.002)), ['start@2']);
  // −45 dB: 10 s of the same noise starts nothing.
  const g = new VadGate({ minDb: -45 });
  assert.equal(g.needFrames, Math.ceil(200 / 32));
  assert.deepEqual(run(g, noise(312, 0.002)), []);
  assert.equal(g.speaking, false);
  // Then the user speaks: a take starts once speech has been above the threshold for the hold (7 frames, 224 ms).
  assert.deepEqual(run(g, speech(20, 0.12)), ['start@6']);
  // A loud blip shorter than the hold (a door, a cough: 4 frames, 128 ms) between noise doesn't.
  const b = new VadGate({ minDb: -45 });
  assert.deepEqual(run(b, [...noise(10, 0.002), ...speech(4, 0.3), ...noise(10, 0.002, 7)]), []);
  // Speech that the VAD doesn't call speech doesn't start one either: both have to agree.
  assert.deepEqual(run(new VadGate({ minDb: -45 }), speech(20, 0.12), 0.1), []);
  // Only the start is gated: a turn under way ends on the VAD's pause as before, quiet or not.
  const e = new VadGate({ minDb: -45, silenceMs: 320 });
  const ev = [...speech(20, 0.12).map((f) => e.step(0.9, dbfs(f))), ...noise(12, 0.002).map((f) => e.step(0.1, dbfs(f)))];
  assert.deepEqual(ev.map((x, i) => (x ? `${x}@${i}` : null)).filter(Boolean), ['start@6', 'end@29']);
});

test('the mic level gate changes at once (the slider moved in Settings while hands-free listens)', () => {
  const g = new VadGate({ minDb: -30 });
  assert.deepEqual(run(g, speech(20, 0.03)), [], 'speech at about −40 to −50 dB is below −30');
  g.setMinDb(-60);
  assert.deepEqual(run(g, speech(20, 0.03)), ['start@6']);
  g.reset();
  g.setMinDb(null);
  assert.equal(g.needFrames, 3);
  assert.deepEqual(run(g, noise(10, 0.002)), ['start@2']);
});

test('the mic level setting: what is kept, and Calibrate', () => {
  assert.equal(parseMicDb(null), null);
  assert.equal(parseMicDb('off'), null);
  assert.equal(parseMicDb(String(MIC_DB_MIN)), null, 'the lowest stop is off');
  assert.equal(parseMicDb('-45'), -45);
  assert.equal(parseMicDb('-44.6'), -45);
  assert.equal(parseMicDb('-10'), null);
  assert.equal(parseMicDb('loud'), null);
  // 3 s of room noise (≈94 frames) → a margin above its loud end, within the slider.
  const levels = noise(94, 0.002).map(dbfs);
  const t = calibrateMicDb(levels)!;
  assert.ok(t > Math.max(...levels) && t < -40, `threshold ${t}, noise up to ${Math.max(...levels)}`);
  assert.deepEqual(run(new VadGate({ minDb: t }), noise(94, 0.002, 3)), [], 'the calibrated threshold ignores that noise');
  assert.deepEqual(run(new VadGate({ minDb: t }), speech(20, 0.12)), ['start@6'], 'and hears speech');
  assert.equal(calibrateMicDb([]), null);
  assert.equal(calibrateMicDb([-5, -6, -4]), MIC_DB_MAX, 'a loud room: the top of the slider');
  assert.equal(calibrateMicDb([-100, -100]), MIC_DB_MIN + 1, 'a silent mic: the lowest threshold that is on');
});

test('audio helpers: resample and WAV bytes', () => {
  const x = resample(new Float32Array(48000).fill(0.5), 48000, 16000);
  assert.equal(x.length, 16000);
  assert.ok(Math.abs(x[100]! - 0.5) < 1e-6);
  const w = wavBytes(new Float32Array([0, 1, -1]), 24000);
  assert.equal(w.length, 44 + 6);
  assert.equal(Buffer.from(w.subarray(0, 4)).toString(), 'RIFF');
  assert.equal(new DataView(w.buffer).getUint32(24, true), 24000);
});

test('the vendored libraries are the ones VERSIONS.json lists (no CDN for code)', () => {
  const dir = path.join(import.meta.dirname, '..', 'web', 'vendor', 'voice');
  const v = JSON.parse(fs.readFileSync(path.join(dir, 'VERSIONS.json'), 'utf8'));
  for (const [f, sha] of Object.entries(v.sha256 as Record<string, string>)) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex'), sha, f);
  // The worker and the engine fetch code only from this server.
  for (const f of ['voiceworker.js', 'browservoice.js', 'onevoice.js']) {
    const src = fs.readFileSync(path.join(dir, '..', '..', f), 'utf8');
    assert.ok(!/cdn\.jsdelivr|unpkg\.com|cdnjs/.test(src), f);
  }
});

test('ONNX Runtime Web 1.31.1 JSPI build (0.4.10 V6): vendored beside the others, listed with its sha256 and its licence', () => {
  const dir = path.join(import.meta.dirname, '..', 'web', 'vendor', 'voice');
  const v = JSON.parse(fs.readFileSync(path.join(dir, 'VERSIONS.json'), 'utf8'));
  for (const f of ['ort-jspi/ort.jspi.min.mjs', 'ort-jspi/ort-wasm-simd-threaded.jspi.mjs', 'ort-jspi/ort-wasm-simd-threaded.jspi.wasm']) {
    assert.ok(v.sha256[f], `${f} in VERSIONS.json`);
    assert.ok(fs.existsSync(path.join(dir, f)), f);
  }
  assert.equal(v.packages['ort-plain'], '1.31.1');
  // The build script copies it from the same package as ort-wasm/ (onnxruntime-web 1.31.1, MIT).
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'build-voice-vendor.mjs'), 'utf8'), /ort-jspi/);
  assert.match(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), /ort-jspi\//);
  assert.match(fs.readFileSync(path.join(import.meta.dirname, '..', 'THIRD_PARTY_LICENSES.md'), 'utf8'), /web\/vendor\/voice\/ort-jspi\/` \| ONNX Runtime Web \| MIT/);
});

test('Parakeet 110M (0.4.9 V5): the catalogue entry, its files from a public repo at a pinned revision, mirrored for "auto"', () => {
  const m = ASR_MODELS['parakeet-110m'];
  assert.ok(m);
  assert.equal(m.repo, 'mewse/parakeet-tdt_ctc-110m-onnx-int4');
  assert.match(m.licence ?? '', /^CC BY 4\.0 .*NVIDIA Parakeet TDT-CTC 110M/);
  assert.equal(m.kind, 'tdt');
  assert.equal(m.fallback, 'moonshine-base', 'a trap or a stuck set-up falls back to Moonshine base');
  assert.ok(!m.needsGpu, 'it runs on WASM too (about 1 s per 10 s of speech)');
  assert.ok(!m.heavy, 'light: not let go of after a minute');
  assert.equal(m.numbers, 'words', 'it says numbers as words: spokenNumbers puts digits');
  assert.deepEqual(m.tdt, { layout: 'nemo', encoder: 'encoder-model.onnx', small: { decoderJoint: 'decoder_joint-model.onnx' }, vocabTxt: 'vocab.txt', vocab: 1025, blank: 1024, hidden: 512, mels: 80, predLayers: 1 });
  assert.deepEqual(modelFiles(m, 'webgpu'), ['vocab.txt', 'encoder-model.onnx', 'decoder_joint-model.onnx', 'README.md']);
  assert.ok(m.mb.webgpu <= 110 && m.mb.wasm <= 110);
  assert.equal(REVISIONS['mewse/parakeet-tdt_ctc-110m-onnx-int4'], '0c0efa6d1b69d8a6dfcf4b3a4f78f5a2fc2369de');
  assert.ok(choiceFiles({ asr: 'auto', tts: 'kitten-nano', device: 'auto' }).some((f) => f.repo === m.repo && f.file === 'encoder-model.onnx'), '"auto" mirrors it');
  // Without WebGPU, chosen by hand: it runs on WASM (no fallback needed).
  assert.equal(asrFor('parakeet-110m', 'wasm'), 'parakeet-110m');
  assert.equal(asrFor('auto', 'webgpu', 'parakeet-110m'), 'parakeet-110m');
  // Existing users who chose a model keep it: only 'auto' follows the recommendation.
  assert.equal(asrFor('moonshine-base', 'webgpu', 'parakeet-110m'), 'moonshine-base');
  assert.equal(asrFor('fluid-speech-mini', 'webgpu', 'parakeet-110m'), 'fluid-speech-mini');
});

test('spokenNumbers (0.4.9 V5): number words to digits where it is safe', () => {
  const cases: [string, string][] = [
    ['i need twenty five copies', 'i need 25 copies'],
    ['Twenty-five people came', '25 people came'],
    ['about two hundred and fifty rupees', 'about 250 rupees'],
    ['three thousand four hundred', '3400'],
    ['one hundred', '100'],
    ['two thousand twenty five', '2025'],
    ['in nineteen ninety five', 'in 1995'],
    ['by twenty twenty six', 'by 2026'],
    ['my pin code is six three one three two nine', 'my pin code is 631329'],
    ['call nine eight four five zero one two three four five', 'call 9845012345'],
    ['on the twenty fifth of may', 'on the 25th of may'],
    ['the twelfth floor', 'the 12th floor'],
    ['twenty five percent off', '25% off'],
    ['five percent', '5%'],
    ['one point five litres', '1.5 litres'],
    ['eleven people', '11 people'],
    ['ten minutes', '10 minutes'],
    // Left as words: single small numbers, "a hundred", ordinals under ten, two digits said apart, number-ish words.
    ['one of them said no one came', 'one of them said no one came'],
    ['i have three kids', 'i have three kids'],
    ['a hundred times', 'a hundred times'],
    ['the first and second', 'the first and second'],
    ['two three', 'two three'],
    ['hundreds of thousands', 'hundreds of thousands'],
    ['someone, anyone', 'someone, anyone'],
    // Punctuation ends a number.
    ['twenty, five', '20, five'],
    ['Call me at five thirty.', 'Call me at five thirty.'],
    ['', ''],
  ];
  for (const [said, want] of cases) assert.equal(spokenNumbers(said), want, said);
});
