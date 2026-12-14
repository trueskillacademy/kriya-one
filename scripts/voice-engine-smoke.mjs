#!/usr/bin/env node
// NAT-MACX64-ONNX · Native voice engine smoke test: installs this platform's pinned ONNX Runtime voice engine
// (server/voiceengineinstall.ts: onnxruntime-node 1.19.2 on Intel Macs, 1.31.1 elsewhere) into a throwaway folder,
// then runs the real models on CPU with timings: Kitten TTS nano speaks a sentence, Parakeet 110M and Moonshine tiny
// transcribe it, Silero VAD scores it. Exits 1 when a step fails or the transcript misses the words.
//
//   node scripts/voice-engine-smoke.mjs --dir <empty folder> [--out result.json] [--wav spoken.wav]
//        [--tts kitten-nano,supertonic-3] [--asr parakeet-110m,moonshine-tiny]   (the first TTS model's audio is transcribed)
//   (the voice models come from Kriya's pinned model mirror; KRIYA_VOICE_MODELS_DIR reuses a model cache)
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const args = process.argv.slice(2);
const opt = (k, d = '') => {
  const i = args.indexOf(k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const dir = path.resolve(opt('--dir', ''));
if (!opt('--dir')) {
  console.error('usage: node scripts/voice-engine-smoke.mjs --dir <empty folder> [--out result.json] [--wav spoken.wav]');
  process.exit(2);
}
const engineRoot = path.join(dir, 'engine');
const modelsDir = process.env.KRIYA_VOICE_MODELS_DIR || path.join(dir, 'voice-models');
process.env.KRIYA_VOICE_ENGINE_DIR = engineRoot;
process.env.KRIYA_VOICE_EP = 'cpu';
delete process.env.KRIYA_VOICE_MOCK;

const list = (k, d) => opt(k, d).split(',').map((s) => s.trim()).filter(Boolean);
const TTS = list('--tts', 'kitten-nano');
const ASR = list('--asr', 'parakeet-110m,moonshine-tiny');
const PHRASE = 'Hello from Kriya. The weather is nice today.';
const WANT = ['hello', 'weather', 'nice', 'today'];

const result = { ok: false, platform: process.platform, arch: process.arch, node: process.version, phrase: PHRASE, steps: {} };
const out = opt('--out');
const finish = (code) => {
  const text = JSON.stringify(result, null, 2);
  if (out) fs.writeFileSync(out, text + '\n');
  console.log(text);
  process.exit(code);
};
const step = async (name, fn) => {
  const t0 = performance.now();
  try {
    const r = await fn();
    result.steps[name] = { ok: true, ms: Math.round(performance.now() - t0), ...(r ?? {}) };
    console.error(`smoke: ${name}: ok (${result.steps[name].ms} ms)`);
    return r;
  } catch (e) {
    result.steps[name] = { ok: false, ms: Math.round(performance.now() - t0), error: String(e?.stack || e).slice(0, 2000) };
    result.failed = name;
    console.error(`smoke: ${name}: FAILED: ${e?.message || e}`);
    finish(1);
  }
};

const inst = await import('../server/voiceengineinstall.ts');
const voiceModels = await import('../server/voicemodels.ts');
const { detectProfile, VoiceRuntimeManager } = await import('../server/voicedaemon/runtime.ts');
const drivers = await import('../server/voicedaemon/drivers.ts');
const { encodeWav, resampleMono } = await import('../server/voicedaemon/wav.ts');

result.engine = { version: inst.onnxEngineVersion(), bin: inst.ortHostBinRel() };

await step('install', async () => {
  fs.mkdirSync(engineRoot, { recursive: true });
  const r = await inst.installOnnxEngine({ engineRoot });
  return { dir: r.dir, mb: Math.round(r.bytes / 1e5) / 10, packages: inst.onnxRuntimeFor().packages.map((p) => `${p.name}@${p.version}`) };
});

await step('status', async () => {
  // What Settings → Voice reads (GET /api/one/voice/engine): the engine must show as installed.
  const st = inst.voiceEnginesStatus(engineRoot);
  if (!st.onnx.installed) throw new Error(`voiceEnginesStatus says the ONNX engine is not installed (${st.onnx.dir})`);
  return { installed: st.onnx.installed, version: st.onnx.version };
});

await step('load-ort', async () => {
  const ort = await drivers.loadOrt();
  const bin = path.join(inst.onnxNodeModulesDir(engineRoot), 'onnxruntime-node', ...inst.ortHostBinRel().split('/'));
  return { ortVersion: ort.env?.versions?.node ?? ort.env?.versions?.common ?? '', files: fs.readdirSync(bin) };
});

fs.mkdirSync(modelsDir, { recursive: true });
voiceModels.setRoot(modelsDir);
const profile = { ...detectProfile(process.env), softIdleMs: 3_600_000, hardIdleMs: 3_600_000 };
const runtime = new VoiceRuntimeManager(profile, { forceCpu: true, onHardIdle: () => {} });
result.models = { tts: TTS, asr: ASR };
result.profile = { id: profile.id, ramGb: profile.ramGb, cpus: profile.cpus, threads: profile.intraOpNumThreads };

let spoken = null;
for (const model of TTS) {
  await step(`tts-load:${model}`, async () => {
    await drivers.getOrLoadTts(model, runtime);
  });
  await step(`tts:${model}`, async () => {
    const r = await drivers.runTts(PHRASE, runtime, { model });
    const secs = r.audio.length / r.rate;
    if (secs < 1) throw new Error(`only ${secs.toFixed(2)} s of audio`);
    let peak = 0;
    for (const v of r.audio) peak = Math.max(peak, Math.abs(v));
    if (peak < 0.01) throw new Error('silent audio');
    if (!spoken) {
      spoken = r;
      if (opt('--wav')) fs.writeFileSync(opt('--wav'), encodeWav(r.audio, r.rate));
    }
    return { audioS: Math.round(secs * 100) / 100, rate: r.rate, peak: Math.round(peak * 1000) / 1000, inferMs: r.ms, rtf: Math.round((r.ms / 1000 / secs) * 1000) / 1000 };
  });
}

const audio16k = resampleMono(spoken.audio, spoken.rate, 16000);
const audioS = audio16k.length / 16000;
for (const model of ASR) {
  await step(`asr-load:${model}`, async () => {
    await drivers.getOrLoadAsr(model, runtime);
  });
  await step(`asr:${model}`, async () => {
    const r = await drivers.runAsr(audio16k, runtime, { model });
    const words = r.text.toLowerCase().replace(/[^a-z ]+/g, ' ');
    const missing = WANT.filter((w) => !words.includes(w));
    if (missing.length > 1) throw new Error(`transcript "${r.text}" misses ${missing.join(', ')}`);
    return { text: r.text, inferMs: r.ms, rtf: Math.round((r.ms / 1000 / audioS) * 1000) / 1000 };
  });
}

await step('vad:silero', async () => {
  const vad = await drivers.getOrLoadVad(runtime);
  vad.reset();
  let maxP = 0;
  for (let i = 0; i + 512 <= audio16k.length; i += 512) maxP = Math.max(maxP, await vad.probability(audio16k.subarray(i, i + 512)));
  vad.reset();
  let silentP = 0;
  const silence = new Float32Array(512);
  for (let i = 0; i < 20; i++) silentP = Math.max(silentP, await vad.probability(silence));
  if (maxP < 0.5) throw new Error(`speech probability only ${maxP.toFixed(2)}`);
  return { speechP: Math.round(maxP * 100) / 100, silenceP: Math.round(silentP * 100) / 100 };
});

await runtime.dispose().catch(() => {});
result.ok = true;
finish(0);
