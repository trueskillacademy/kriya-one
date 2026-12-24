// The in-browser voice engine's pure parts (no DOM, no worker): the model tables, how a reply is cut into sentences,
// how a long take is cut into pieces at pauses, the VAD's turn-taking, the device choice and the Whisper vocabulary
// prompt. web/browservoice.js (the page side) and web/voiceworker.js (the models) use them; test/browservoice.test.ts
// tests them in Node.

/**
 * Speech-to-text models. dtype per device: what is downloaded (quantized where it costs little accuracy). mb: the
 * download in MB for that choice (the ONNX files; tokenizer and config are a few hundred KB more). maxS: the longest
 * piece a model hears at once (a take is cut at pauses into pieces up to this long).
 */
export const ASR_MODELS = {
  'moonshine-base': {
    label: 'Moonshine base',
    tier: 'light',
    note: 'fast on any computer and light on the GPU (English); the standard on light graphics',
    repo: 'onnx-community/moonshine-base-ONNX',
    licence: 'MIT',
    kind: 'moonshine',
    languages: ['en'],
    maxS: 20,
    dtype: { webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' } },
    mb: { webgpu: 154, wasm: 63 },
    ramMb: { webgpu: 750, wasm: 380 },
  },
  'moonshine-tiny': {
    label: 'Moonshine tiny',
    note: 'the lightest: for slower machines and phones',
    repo: 'onnx-community/moonshine-tiny-ONNX',
    licence: 'MIT',
    kind: 'moonshine',
    languages: ['en'],
    maxS: 20,
    dtype: { webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' } },
    mb: { webgpu: 76, wasm: 28 },
    ramMb: { webgpu: 640, wasm: 260 },
  },
  'whisper-base': {
    label: 'Whisper base',
    note: 'hears your vocabulary (names) as a prompt; many languages, less accurate than large',
    repo: 'onnx-community/whisper-base',
    licence: 'Apache-2.0 (Whisper: MIT)',
    kind: 'whisper',
    languages: 'many',
    maxS: 28,
    dtype: { webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' } },
    mb: { webgpu: 206, wasm: 77 },
    ramMb: { webgpu: 1450, wasm: 440 },
  },
  'whisper-large-v3-turbo': {
    label: 'Whisper large-v3-turbo',
    note: 'many languages (Hindi, Kannada, Tamil…) with your vocabulary as a prompt: for strong machines (a GPU, 16 GB+)',
    repo: 'onnx-community/whisper-large-v3-turbo',
    licence: 'MIT (Whisper)',
    kind: 'whisper',
    languages: 'many',
    maxS: 28,
    needsGpu: true,
    dtype: { webgpu: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' }, 'webgpu-nof16': { encoder_model: 'q4', decoder_model_merged: 'q4' }, wasm: { encoder_model: 'q4', decoder_model_merged: 'q4' } },
    mb: { webgpu: 564, 'webgpu-nof16': 759, wasm: 759 },
    ramMb: { webgpu: 2760, 'webgpu-nof16': 2760, wasm: 2760 },
  },
  // 0.4.9 V5: NVIDIA Parakeet TDT-CTC 110M, the standard outside a Mac where the GPU passes the self-test. On 500 real
  // Indian-English clips 14.4 % WER against Moonshine base's 17.5 % (job asr-small-indian, REPORT.md); weaker on Indian
  // names, and it says numbers as words (numbers: 'words': spokenNumbers puts digits). The int4 build by mewse (public,
  // CC BY 4.0): 101 MB, ~0.9 s per 10 s of speech on WebGPU, ~1.1 s on WASM. A q4 build with fp32 convolutions is
  // faster on WebGPU (0.26 s) but not published anywhere; hosting it is a decision of its own (see the job's REPORT).
  'parakeet-110m': {
    label: 'Parakeet 110M',
    note: 'accurate and light, Indian English too; numbers as digits; the standard on a PC with a GPU',
    repo: 'mewse/parakeet-tdt_ctc-110m-onnx-int4',
    licence: 'CC BY 4.0 (NVIDIA Parakeet TDT-CTC 110M; ONNX int4 build by mewse)',
    kind: 'tdt',
    languages: ['en'],
    maxS: 30,
    fallback: 'moonshine-base',
    numbers: 'words',
    dtype: { webgpu: 'int4', wasm: 'int4' },
    tdt: { layout: 'nemo', encoder: 'encoder-model.onnx', small: { decoderJoint: 'decoder_joint-model.onnx' }, vocabTxt: 'vocab.txt', vocab: 1025, blank: 1024, hidden: 512, mels: 80, predLayers: 1 },
    files: { all: ['vocab.txt', 'encoder-model.onnx', 'decoder_joint-model.onnx', 'README.md'] },
    mb: { webgpu: 101, wasm: 101 },
    ramMb: { webgpu: 700, wasm: 450 },
  },
  // 0.4.8: Parakeet TDT models on ONNX Runtime Web (web/asrnets.js + web/voiceworker.js makeTdt), and Qwen3-ASR.
  'parakeet-ultra': {
    label: 'Parakeet Ultra',
    tier: 'high',
    note: 'the most accurate English here (Open ASR Leaderboard WER 6.56, Indian English 3.87); heavy: may slow other pages',
    repo: 'ryusei-46/parakeet-ultra-ONNX-WebGPU',
    licence: 'CC BY 4.0 (Moondream Parakeet Ultra, from NVIDIA Parakeet TDT 0.6B v3)',
    kind: 'tdt',
    languages: ['en'],
    languageNote: 'English (it knows 25 European languages too)',
    maxS: 30,
    needsGpu: true,
    heavy: true,
    fallback: 'moonshine-base',
    dtype: { webgpu: 'int4', wasm: 'int4' },
    tdt: { layout: 'nemo', encoder: 'int4/encoder.onnx', encoderData: 'int4/encoder.onnx.data', small: { decoderJoint: 'fp32/decoder_joint.onnx' }, vocabTxt: 'vocab.txt', vocab: 8193, blank: 8192 },
    files: { all: ['vocab.txt', 'int4/encoder.onnx', 'int4/encoder.onnx.data', 'fp32/decoder_joint.onnx'] },
    mb: { webgpu: 497, wasm: 497 },
    ramMb: { webgpu: 1000, wasm: 1000 },
  },
  'fluid-speech-mini': {
    label: 'Fluid Speech Mini',
    tier: 'standard',
    note: 'accurate English dictation, good with other voices in the room: try it if your computer has a strong GPU (the standard on a Mac with Apple silicon)',
    repo: 'mosiah/fluid-speech-mini-onnx-webgpu',
    licence: 'CC BY 4.0 (Fluid Speech Mini by FluidVoice. Built on NVIDIA Parakeet TDT 0.6B v3 and Moondream Parakeet Ultra)',
    kind: 'tdt',
    languages: ['en'],
    maxS: 30,
    needsGpu: true,
    heavy: true,
    fallback: 'moonshine-base',
    dtype: { webgpu: 'int2/int4', wasm: 'int2/int4' },
    tdt: { layout: 'hf', frontend: 'frontend.onnx', encoder: 'encoder.onnx', encoderData: 'encoder.onnx.data', small: { decoder: 'decoder.onnx', joint: 'joint.onnx' }, tokenizer: 'tokenizer.json', vocab: 8193, blank: 8192, eos: 3, chunk: 50 },
    files: { all: ['config.json', 'tokenizer.json', 'frontend.onnx', 'encoder.onnx', 'encoder.onnx.data', 'decoder.onnx', 'joint.onnx', 'LICENSE', 'NOTICE'] },
    mb: { webgpu: 299, wasm: 299 },
    ramMb: { webgpu: 900, wasm: 1250 },
  },
  // 0.4.10 V6: Reson8 Rumble-2-Flash (Apache-2.0; a Qwen3-ASR-0.6B fine-tune), build A of the V6 job: 4-bit encoder,
  // 8-bit GQA decoder, int8 embedding table looked up in JS. 10.85 % WER on the 500 real Indian-English clips
  // (Parakeet 110M 14.6 %, Moonshine base 17.5 %), names and numbers far better; 0.52 s per 10 s on a GB10, 0.84 s on
  // an M4 MacBook Air, ~2–2.8 GB more memory. WebGPU only, on ONNX Runtime Web's JSPI build (web/rumbleasr.js +
  // web/voiceworker.js makeRumble); WASM takes 5–16 s per 10 s, so never there. Opt-in only: never 'auto', offered
  // only where asrOffered says (WebGPU, JSPI, and the GPU check's tier at minTier: gpuCapable).
  'rumble-2-flash': {
    label: 'Rumble-2-Flash',
    note: 'best for Indian English (names and numbers too), ~600 MB, needs a strong GPU',
    // Kriya's name for the model repo (web/ names no organisation: test/brand.test.ts). The server maps it to the
    // Hugging Face repo (server/voicemodels.ts UPSTREAM_REPOS) and pins its revision (REVISIONS); a server's own model
    // folder (LOCAL_SOURCES: $KRIYA_MODEL_DIR/rumble-2-flash-web) still comes first when it has the files.
    repo: 'kriya-local/rumble-2-flash-web',
    hosted: true, // on Hugging Face: the server's mirror downloads it, and the worker may fetch it from there directly
    licence: 'Apache-2.0 (Reson8 Rumble-2-Flash, from Qwen3-ASR-0.6B; converted and quantised for the browser by Kriya)',
    kind: 'rumble',
    languages: ['en'],
    languageNote: 'English (best with Indian English)',
    maxS: 30,
    needsGpu: 'strict',
    heavy: true,
    optIn: true,
    minTier: 'strong', // gpuTier's tier it needs (fitsHere); GPU_STRONG_OFFERS names it
    fallback: 'parakeet-110m',
    dtype: { webgpu: 'q4 encoder, q8 decoder', wasm: 'q4 encoder, q8 decoder' },
    files: { all: ['prompt_config.json', 'mel_filters.json', 'tokenizer.json', 'embed_scales.f32.bin', 'embed_tokens.int8.bin', 'encoder.onnx', 'decoder.onnx', 'LICENSE', 'README.md'] },
    mb: { webgpu: 608, wasm: 608 },
    ramMb: { webgpu: 2100, wasm: 2100 },
  },
};
/** The model an install uses when nobody chose one: 'auto' = the one recommended for each browser (recommendAsr). */
export const DEFAULT_ASR = 'auto';
/** What 'auto' becomes where nothing better can run (no WebGPU), and what installs set up before 0.4.8 had. */
export const BASE_ASR = 'moonshine-base';
/**
 * The speech-to-text model that actually runs here: 'auto' → the recommended one (rec, recommendAsr's id); a model
 * that needs WebGPU gives way to its fallback where there is none (device: the engine's), unless the user asked for
 * the CPU in Settings → Advanced (cpuChosen: then it runs on WASM, slower, as chosen).
 */
export function asrFor(id, device, rec = null, cpuChosen = false, { capable = true, measured = {} } = {}) {
  let m = id === 'auto' || !ASR_MODELS[id] ? (rec && ASR_MODELS[rec] ? rec : BASE_ASR) : id;
  // An opt-in model (Rumble-2-Flash, 0.4.10 V6) gives way to its fallback on a GPU that isn't capable (capable:
  // jspiHere() && gpuCapable(the GPU check's tier here)), or where it ran slower than ASR_SLOW; one that needs WebGPU
  // strictly, without it, even with the CPU chosen (it would take seconds per second there).
  const out = (x) => ASR_MODELS[x].fallback && ((ASR_MODELS[x].needsGpu === 'strict' && device !== 'webgpu') || (ASR_MODELS[x].optIn && (!capable || (measured?.[x] ?? 0) > ASR_SLOW)));
  for (let i = 0; i < 4 && out(m); i++) m = ASR_MODELS[m].fallback;
  if (cpuChosen && id !== 'auto') return m;
  for (let i = 0; i < 4 && ASR_MODELS[m].needsGpu && ASR_MODELS[m].fallback && device !== 'webgpu'; i++) m = ASR_MODELS[m].fallback;
  return m;
}

/**
 * A GPU strong enough for an opt-in model (Rumble-2-Flash): the GPU check's tier (gpuTier, 0.4.10 G1; page side
 * browservoice.js gpuTierHere) at the model's minTier (fitsHere; 'strong' for Rumble-2-Flash, which GPU_STRONG_OFFERS
 * names). tier 'none' covers no WebGPU and software adapters; small buffers, a slow or failed Parakeet 110M, too
 * little RAM (said in Settings), page jank and throttling all lower the tier.
 */
export function gpuCapable(t, id = 'rumble-2-flash') {
  return !!t && t.tier !== 'none' && fitsHere(t, { minTier: ASR_MODELS[id]?.minTier ?? 'strong' }).ok;
}
/** WebAssembly JSPI (Chrome/Edge 137+): ONNX Runtime Web's JSPI build needs it. w: the WebAssembly namespace. */
export const jspiHere = (w = globalThis.WebAssembly) => typeof w?.Suspending === 'function' && typeof w?.promising === 'function';
/**
 * Is the model offered (a card in Settings → Voice) in this browser? Opt-in ones only with JSPI and a GPU whose tier
 * (tier: gpuTier's result) passes gpuCapable.
 */
export function asrOffered(id, { tier = null, jspi = jspiHere() } = {}) {
  return !ASR_MODELS[id]?.optIn || (!!jspi && gpuCapable(tier, id));
}
/**
 * After a failed load or take: does this model give way to its fallback (and count as broken here)? An opt-in model
 * on any failure (its files missing on this server, no JSPI, a lost GPU…); the others on a trap or when stuck.
 */
export const asrFallsBack = (model, e) => !!e?.stuck || asrTrap(e) || !!ASR_MODELS[model]?.optIn;

/**
 * The English speech-to-text choices, lightest first (0.4.8): Settings and the setup's Voice step show them in this
 * order. heavy (Fluid Speech Mini, Parakeet Ultra): a 0.6B encoder on the GPU, loaded on the first take, released
 * after ASR_IDLE_MS without one; Parakeet Ultra is never picked for anyone, Fluid Speech Mini only on a Mac with
 * Apple silicon.
 */
export const ASR_CHOICES = [
  ['moonshine-tiny', 'Lightest'],
  ['moonshine-base', 'Light'],
  ['parakeet-110m', 'Accurate, light'],
  ['fluid-speech-mini', 'Strong GPU'],
  ['parakeet-ultra', 'Most accurate'],
  ['rumble-2-flash', 'Best for Indian English'],
];
/** A heavy model with no take for this long lets go of its GPU session (the next take loads it again). */
export const ASR_IDLE_MS = 2 * 60_000;
/** Slower than this (seconds per second of audio) is too slow: not recommended, and the hint to switch says so. */
export const ASR_SLOW = 0.5;

/**
 * GPU classes from the WebGPU self-test (browservoice.js gpuBench: a tiled f32 1024² matrix multiply, GFLOP/s) and the
 * adapter's limits, for Whisper (not English). Measured in headless Chromium on the maintainers' build machine (NVIDIA
 * GB10, Vulkan): ~2,300 GFLOP/s; SwiftShader (software): 2.
 */
export const GPU_CAPABLE_GFLOPS = 1000;
export const GPU_MODEST_GFLOPS = 400;
/**
 * The WebGPU self-test passes at this: under it the GPU is weak, whatever else it says (a software adapter, SwiftShader:
 * 1–2). 0.4.9 V5 recommended Parakeet 110M on this number alone; but the desk's Intel UHD (i3-1215U) measures 96–98
 * (headless Chrome), right at the line, was rated capable in the founder's Chrome, and could not carry the models it
 * was then offered: since 0.4.10 gpuTier decides.
 */
export const GPU_SELFTEST_GFLOPS = 100;

// ---------------------------------------------------------------- the GPU tier (0.4.10, G1)

/**
 * How capable this browser's GPU is, from more than one GFLOP/s number: none | weak | mid | strong (lowest first).
 * none: no WebGPU, or a software / fallback adapter. weak: light models only (Moonshine). mid: the standard models
 * (Parakeet 110M). strong: those, and heavy opt-in models (Rumble-2-Flash) are offered too.
 */
export const GPU_TIERS = ['none', 'weak', 'mid', 'strong'];
/**
 * Sustained GFLOP/s (web/gpucheck.js sustainedCheck, the self-test's matmul for ~3 s): under mid it's weak, from
 * strong on it may be strong. Measured: the desk's Intel UHD (i3-1215U) 98, NVIDIA GB10 2,246, SwiftShader 1.
 */
export const GPU_SUSTAINED = { mid: 250, strong: 800 };
/**
 * Page jank while the GPU is under load: frame p95 more than addedP95 ms over the page's own p95 before the load (at
 * least a 60 Hz frame), or longShare more of the frames longer than 50 ms. Over weak's: other pages would stutter
 * (weak); over mid's: at most mid.
 */
export const GPU_JANK = { weak: { addedP95: 33, longShare: 0.2 }, mid: { addedP95: 17, longShare: 0.05 } };
/** The heavy opt-in models offered on a strong GPU (0.4.10: Rumble-2-Flash, from the voice-rumble work). */
export const GPU_STRONG_OFFERS = ['rumble-2-flash'];
const TIER_TEXT = { none: 'light models, on the CPU', weak: 'light models only', mid: 'light and standard models', strong: 'every model, heavy ones too (your choice)' };
const tierRank = (t) => GPU_TIERS.indexOf(t);
const GiB = 2 ** 30;

/**
 * What kind of GPU the adapter is, from what every Chromium says (vendor, architecture; description and type only with
 * developer features, used when there): {kind: 'none' | 'software' | 'integrated' | 'unified' | 'discrete' | 'mobile'
 * | 'unknown', name (for "This computer: …"), cap (the highest tier it can reach), lowPower (an older integrated Intel)}.
 */
export function gpuClass(gpu) {
  if (!gpu) return { kind: 'none', name: 'no WebGPU in this browser', cap: 'none' };
  const v = String(gpu.vendor ?? '').toLowerCase();
  const arch = String(gpu.architecture ?? '').toLowerCase();
  const desc = String(gpu.description ?? '');
  const type = String(gpu.type ?? '').toLowerCase();
  if (gpu.isFallbackAdapter || /\bcpu\b/.test(type) || /swiftshader|llvmpipe|lavapipe|software/i.test(`${v} ${arch} ${desc}`)) return { kind: 'software', name: 'no GPU for WebGPU here (software rendering)', cap: 'none' };
  if (/apple/.test(v)) return { kind: 'unified', name: 'Apple silicon graphics', cap: 'strong' };
  if (/nvidia/.test(v)) return { kind: /integrated/.test(type) || /gb10|tegra|orin|jetson|thor/i.test(desc) ? 'unified' : 'discrete', name: 'NVIDIA graphics', cap: 'strong' };
  if (/intel/.test(v)) {
    if (/12hp|hpg|alchemist|battlemage|\barc\b/.test(`${arch} ${desc.toLowerCase()}`) || /discrete/.test(type)) return { kind: 'discrete', name: 'Intel Arc graphics', cap: 'strong' };
    // gen-7 … gen-12lp: HD, UHD and Iris Xe (up to 13th-generation Core); xe-lpg (Meteor Lake) and later are newer.
    const lowPower = !arch || /^gen-?\d+(lp)?$|^xe-?lp$/.test(arch);
    return { kind: 'integrated', name: 'integrated Intel graphics', cap: lowPower ? 'weak' : 'mid', lowPower };
  }
  if (/\bamd\b|\bati\b/.test(v)) {
    const igpu = /integrated/.test(type) || /radeon\(tm\) graphics|vega \d+ graphics|\b[6-8]\d0m\b/i.test(desc) || (!desc && /rdna-3/.test(arch));
    return igpu ? { kind: 'integrated', name: 'integrated AMD Radeon graphics', cap: 'mid' } : { kind: 'discrete', name: 'AMD Radeon graphics', cap: 'strong' };
  }
  if (/qualcomm/.test(v)) return { kind: 'mobile', name: 'Qualcomm Adreno graphics', cap: 'mid' };
  if (/\barm\b|mali|imgtec|imagination|powervr|samsung|mediatek|broadcom/.test(v)) return { kind: 'mobile', name: 'phone-class graphics', cap: 'weak' };
  return { kind: 'unknown', name: `${gpu.vendor ? `${gpu.vendor} ` : ''}graphics`, cap: 'mid' };
}

/**
 * The GPU tier (0.4.10, G1). gpu: web/gpucheck.js adapterProfile ({vendor, architecture, description?, type?,
 * isFallbackAdapter, f16, maxBufferSize, maxStorageBufferBindingSize}) or null; gflops: the quick self-test (gpuBench)
 * or null; sustained: sustainedCheck's result or null; ramGb: what the user told Settings; deviceMemory: the browser's
 * (Chromium says up to 8 on most computers, more on some); measured / failed: real takes here (as recommendAsr).
 * Returns {tier, kind, name, line ("This computer: … — …"), checked ('none' | 'quick' | 'sustained'), reasons (why not
 * higher), offers (heavy opt-in models, on a strong GPU), f16}.
 *
 * The rules: a tier from what was measured (sustained GFLOP/s; else the quick self-test, provisional: only a discrete or
 * unified GPU reaches strong on it); then each signal can only lower it: the kind of GPU (an older integrated Intel is
 * weak, other integrated graphics at most mid), the page stuttering or the GPU throttling under load, little RAM,
 * small buffers, and the standard model (Parakeet 110M) slow or broken here. Nothing measured yet: weak (mid on a Mac,
 * as 0.4.9 did).
 */
export function gpuTier({ gpu = null, gflops = null, sustained = null, ramGb = null, deviceMemory = null, measured = {}, failed = {} } = {}) {
  const c = gpuClass(gpu);
  const reasons = [];
  const out = (tier) => ({ tier, kind: c.kind, name: c.name, line: `This computer: ${c.name} — ${TIER_TEXT[tier]}`, checked: sustained ? 'sustained' : typeof gflops === 'number' ? 'quick' : 'none', reasons, offers: tier === 'strong' ? [...GPU_STRONG_OFFERS] : [], f16: !!gpu?.f16 });
  if (c.cap === 'none') return (reasons.push(gpu ? 'the browser offers only a software GPU' : 'this browser has no WebGPU'), out('none'));
  let tier;
  const s = typeof sustained?.gflops === 'number' ? sustained.gflops : null;
  if (s !== null) {
    tier = s < GPU_SUSTAINED.mid ? 'weak' : s < GPU_SUSTAINED.strong ? 'mid' : 'strong';
    if (tier !== 'strong') reasons.push(`the GPU sustains ${Math.round(s)} GFLOP/s`);
  } else if (typeof gflops === 'number') {
    const solid = c.kind === 'discrete' || c.kind === 'unified';
    tier = gflops < GPU_SELFTEST_GFLOPS ? 'weak' : solid && gflops >= GPU_CAPABLE_GFLOPS ? 'strong' : gflops >= GPU_SUSTAINED.mid ? 'mid' : 'weak';
    if (gflops < GPU_SELFTEST_GFLOPS) reasons.push('the GPU self-test didn’t pass');
    else if (tier !== 'strong') reasons.push(`the quick GPU self-test says ${Math.round(gflops)} GFLOP/s`);
  } else {
    tier = /apple/i.test(String(gpu.vendor)) ? 'mid' : 'weak';
    reasons.push('the GPU hasn’t been checked yet');
  }
  // A signal that lowers the tier, or holds it where it is, says why.
  const cap = (t, why) => {
    if (tierRank(tier) >= tierRank(t) && t !== 'strong') (tier = t), reasons.includes(why) || reasons.push(why);
  };
  const ram = ramGb ?? null;
  // Older integrated Intel graphics (the desk's UHD): weak, unless it measured well under load and has 16 GB+ (said).
  if (c.lowPower) cap(s !== null && s >= GPU_SUSTAINED.mid && ram !== null && ram >= 16 ? 'mid' : 'weak', 'older integrated Intel graphics share the computer’s memory and slow other pages under load');
  else cap(c.cap, c.kind === 'integrated' ? 'integrated graphics share the computer’s memory' : c.kind === 'mobile' ? 'phone-class graphics' : 'a GPU Kriya doesn’t know');
  if (sustained?.load?.frames) {
    const added = (sustained.load.p95 ?? 0) - Math.max(sustained.base?.p95 ?? 0, 16.7);
    const longs = (sustained.load.longShare ?? 0) - (sustained.base?.longShare ?? 0);
    if (added > GPU_JANK.weak.addedP95 || longs > GPU_JANK.weak.longShare) cap('weak', 'the page stuttered while the GPU was busy');
    else if (added > GPU_JANK.mid.addedP95 || longs > GPU_JANK.mid.longShare) cap('mid', 'the page slowed a little while the GPU was busy');
  }
  if (sustained?.first && sustained?.last && sustained.last < sustained.first * 0.6) cap('mid', 'the GPU slowed down under sustained load (throttling)');
  if (ram !== null && ram < 8) cap('weak', `${ram} GB of RAM`);
  // Heavy models add 2–3 GB: strong needs 16 GB+ (said, or the browser says so), except on a discrete GPU (its own memory).
  const has16 = ram !== null ? ram >= 16 : (deviceMemory ?? 0) >= 16;
  if (!has16 && c.kind !== 'discrete') cap('mid', ram !== null ? `${ram} GB of RAM: heavy models want 16 GB or more` : 'the RAM isn’t known: tell Settings this computer’s memory (16 GB or more opens the heavy models)');
  const maxBuf = gpu.maxBufferSize ?? 0;
  const maxBind = gpu.maxStorageBufferBindingSize ?? 0;
  if (maxBuf && maxBuf < 2 ** 28) cap('weak', 'the GPU takes only small buffers');
  if ((maxBuf && maxBuf < GiB) || (maxBind && maxBind < GiB)) cap('mid', 'the GPU’s buffers are too small for a heavy model');
  if ((measured?.['parakeet-110m'] ?? 0) > ASR_SLOW) cap('weak', 'Parakeet 110M ran slowly here');
  if (failed?.['parakeet-110m']) cap('weak', 'Parakeet 110M failed in this browser');
  return out(tier);
}

/**
 * Can a model run here? t: gpuTier's result; need: {minTier ('mid' by default), f16 (it needs shader-f16)} → {ok, why}
 * (why: '' when ok, else a line for the user). The capability check for heavy opt-in models (Rumble-2-Flash: minTier
 * 'strong').
 */
export function fitsHere(t, { minTier = 'mid', f16 = false } = {}) {
  if (!t || tierRank(t.tier) < tierRank(minTier)) return { ok: false, why: `too heavy for ${t?.name ?? 'this computer’s graphics'} (${TIER_TEXT[t?.tier ?? 'none']})` };
  if (f16 && !t.f16) return { ok: false, why: `${t.name} has no shader-f16 in this browser` };
  return { ok: true, why: '' };
}

/**
 * A Mac with Apple silicon: the platform says macOS (navigator.userAgentData.platform 'macOS', or navigator.platform
 * 'MacIntel', which Apple silicon reports too) and the WebGPU adapter is Apple's.
 */
export function appleSilicon({ platform = '', gpu = null } = {}) {
  return /^mac/i.test(String(platform ?? '')) && /apple/i.test(String(gpu?.vendor ?? ''));
}

/**
 * "Recommended for this computer" for speech-to-text, which 'auto' runs. gpu: the adapter ({vendor, architecture,
 * f16, maxBufferSize}) or null; gflops: the self-test's result (null: not run); language: the setting (Kriya's codes);
 * ramGb / deviceMemory as for recommend(); measured: {modelId: seconds per second of audio} from real takes here;
 * mac: appleSilicon(). English: Moonshine base, or Fluid Speech Mini on a Mac with Apple silicon (unless it ran
 * slower than ASR_SLOW here); Parakeet Ultra never (opt-in only: heavy on the GPU). Returns {id, why}.
 */
export function recommendAsr({ gpu = null, gflops = null, sustained = null, tier = null, language = 'en', ramGb = null, deviceMemory = null, measured = {}, mac = false, failed = {} } = {}) {
  const realGpu = !!gpu && pickDevice('auto', gpu) === 'webgpu';
  const ram = ramGb ?? deviceMemory ?? null;
  // 0.4.10 (G1): the GPU tier decides (gpuTier: the kind of GPU, the self-tests, page jank under load, RAM, limits);
  // returned too, for "This computer: …" and for heavy opt-in models.
  const t = tier ?? gpuTier({ gpu, gflops, sustained, ramGb, deviceMemory, measured, failed });
  const res = (id, why) => ({ id, why, tier: t });
  // failed: {modelId: when} of models that broke here even after a restart (asrBroke): never recommended again here.
  const slow = (id) => (measured?.[id] ?? 0) > ASR_SLOW || !!failed?.[id];
  const english = !language || language === 'en';
  if (!realGpu) return english ? res('moonshine-base', 'no WebGPU here: Moonshine runs well on the CPU') : res('whisper-base', 'no WebGPU here: Whisper base hears your language on the CPU');
  // Not English: Whisper (the vocabulary prompt, many languages); large-v3-turbo where the GPU can carry it.
  if (!english) {
    const capable = t.tier === 'strong' && (gpu.maxBufferSize ?? 0) >= 2 ** 30 && (ram === null || ram >= 8) && !slow('parakeet-ultra');
    const modest = t.tier === 'mid' && (gflops === null || gflops >= GPU_MODEST_GFLOPS);
    return capable || (gpu.f16 && modest && (ram === null || ram >= 16)) ? res('whisper-large-v3-turbo', 'your language is not English: Whisper large-v3-turbo on the GPU') : res('whisper-base', 'your language is not English: Whisper base');
  }
  if (mac && t.tier === 'weak' && t.checked === 'sustained') return res('moonshine-base', `${t.name}: light models only, so other pages stay smooth`);
  if (mac && !slow('fluid-speech-mini')) return res('fluid-speech-mini', 'a Mac with Apple silicon: accurate, and its GPU carries it');
  if (mac) return res('moonshine-base', failed?.['fluid-speech-mini'] ? 'Fluid Speech Mini failed in this browser: Moonshine runs reliably' : 'Fluid Speech Mini ran slowly here: Moonshine is quicker');
  // Not a Mac: Parakeet 110M on a mid or strong GPU (heavier models stay opt-in); Moonshine base on a weak one, or
  // where Parakeet 110M ran slowly or broke here.
  if (slow('parakeet-110m')) return res('moonshine-base', failed?.['parakeet-110m'] ? 'Parakeet 110M failed in this browser: Moonshine runs reliably' : 'Parakeet 110M ran slowly here: Moonshine is quicker');
  if (gflops !== null && gflops < GPU_SELFTEST_GFLOPS && !sustained) return res('moonshine-base', 'the GPU self-test didn’t pass here: Moonshine is quick on any computer');
  if (t.tier === 'weak' && t.checked === 'none') return res('moonshine-base', 'the GPU self-test hasn’t run here yet: Moonshine is quick on any computer');
  if (t.tier === 'weak') return res('moonshine-base', `${t.name}: light models only, so other pages stay smooth`);
  return res('parakeet-110m', 'accurate English (Indian English too) and light on the GPU, so other pages stay smooth');
}

/** Accuracy order for "a better model is available" (higher is better, English). */
const ASR_RANK = { 'moonshine-tiny': 0, 'moonshine-base': 1, 'whisper-base': 1, 'parakeet-110m': 2, 'whisper-large-v3-turbo': 2, 'fluid-speech-mini': 3, 'parakeet-ultra': 4, 'rumble-2-flash': 4 };
/**
 * The hint for a user who chose a model (not 'auto'): the recommended one when it is better here, else null. Only
 * what recommendAsr picks is ever suggested (so never Parakeet Ultra, and Fluid Speech Mini only on a Mac).
 */
export function betterAsr(chosen, rec) {
  if (!chosen || chosen === 'auto' || !rec || chosen === rec.id || rec.id === 'parakeet-ultra' || ASR_MODELS[rec.id]?.optIn) return null;
  // Not English: Whisper is recommended; a user on another multilingual model keeps it.
  if (rec.id.startsWith('whisper')) return ASR_MODELS[chosen]?.languages === 'many' && (ASR_RANK[chosen] ?? 0) >= (ASR_RANK[rec.id] ?? 0) ? null : rec;
  return (ASR_RANK[rec.id] ?? 0) > (ASR_RANK[chosen] ?? 0) ? rec : null;
}

/**
 * The slowness hint: a heavy model (the one that runs here) that ran slower than ASR_SLOW here, or stalled → {id:
 * 'moonshine-base', text}; else null. measured as for recommendAsr; stalled: {modelId: when} (browservoice.js).
 */
export function slowAsr(id, measured = {}, stalled = {}) {
  const m = ASR_MODELS[id];
  if (!m?.heavy) return null;
  const x = measured?.[id] ?? 0;
  if (!stalled?.[id] && !(x > ASR_SLOW)) return null;
  const how = stalled?.[id] ? 'stalled here' : `takes ${x.toFixed(1)} s per second of speech here`;
  // An opt-in model (Rumble-2-Flash) names its own fallback (Parakeet 110M); the others Moonshine base.
  const to = m.optIn && m.fallback ? m.fallback : BASE_ASR;
  return { id: to, text: `${m.label} ${how}: switch to ${ASR_MODELS[to].label} for ${to === BASE_ASR ? 'quick, light' : 'lighter'} speech-to-text` };
}

/**
 * One at a time (0.4.9): ONNX Runtime Web has one WASM instance per worker, and its asyncify build (the one WebGPU
 * runs on) unwinds the stack at every GPU wait; a second run (or session) entering it then corrupts it: the worker
 * hangs for good or traps ("memory access out of bounds"), as on a Mac with Fluid Speech Mini when a live preview
 * was still running as the take's final pass started. Transformers.js queues its own runs (Moonshine, Whisper, the
 * VAD); web/voiceworker.js queues everything else that touches ONNX Runtime with this. serial(fn) → fn's result,
 * after every fn queued before it has finished (failed or not).
 */
export function serialQueue() {
  let tail = Promise.resolve();
  return (fn) => {
    const r = tail.then(() => fn());
    tail = r.catch(() => {});
    return r;
  };
}

/**
 * A WebAssembly trap or ONNX Runtime failure after which this worker's ONNX Runtime can't be trusted: start the worker
 * again (web/browservoice.js) rather than run on in a corrupted heap.
 */
export const asrTrap = (e) => /memory access out of bounds|unreachable|RuntimeError|Aborted\(|OrtRun|OrtCreate|out of memory|table index is out of bounds|null function/i.test(String(e?.message ?? e));

/**
 * How long a load or a take's transcription may go without an answer before the worker counts as stuck (ms): generous,
 * since a heavy model may be setting up (its first run on a GPU compiles the shaders: about two minutes on a Mac seen
 * in 0.4.8) and a slow CPU hears at about half real time. Downloads don't count: each progress message restarts it.
 */
export const asrWatchdogMs = (audioS) => Math.round(240_000 + Math.max(0, audioS) * 3000);

/**
 * Text-to-speech engines (pluggable: web/voiceworker.js has one adapter per kind, and ZONOS3 runs its own engine from
 * the page, web/browservoice.js). voices: id → label; the first is the default. fallback: the model used where this
 * one can't run (no WebGPU). ramMb: measured on the desk (Chrome's memory with it loaded, minus without).
 */
/**
 * Optional and bundled Paradee voices (NAT-TINYTTS1). Heart v3 is bundled offline; the other nine are optional
 * downloads served by Kriya One itself (server/voicemodels.ts) from our own GitHub release.
 */
export const PARADEE_VOICES = {
  heart: { id: 'heart', label: 'Heart (US, female)', accent: 'us', gender: 'female', bundled: true, downloadBytes: 0, gainDb: 0 },
  wren: { id: 'wren', label: 'Wren (US, female)', accent: 'us', gender: 'female', bundled: false, downloadBytes: 4764074, gainDb: 1.4 },
  everly: { id: 'everly', label: 'Everly (US, female)', accent: 'us', gender: 'female', bundled: false, downloadBytes: 4785865, gainDb: 1.7 },
  hadley: { id: 'hadley', label: 'Hadley (US, female)', accent: 'us', gender: 'female', bundled: false, downloadBytes: 4777267, gainDb: 2.2 },
  miles: { id: 'miles', label: 'Miles (US, male)', accent: 'us', gender: 'male', bundled: false, downloadBytes: 4781920, gainDb: 2.8 },
  trevor: { id: 'trevor', label: 'Trevor (US, male)', accent: 'us', gender: 'male', bundled: false, downloadBytes: 4785706, gainDb: 1.2 },
  bryony: { id: 'bryony', label: 'Bryony (UK, female)', accent: 'uk', gender: 'female', bundled: false, downloadBytes: 4782672, gainDb: 0.1 },
  maeve: { id: 'maeve', label: 'Maeve (UK, female)', accent: 'uk', gender: 'female', bundled: false, downloadBytes: 4777586, gainDb: 1.4 },
  edwin: { id: 'edwin', label: 'Edwin (UK, male)', accent: 'uk', gender: 'male', bundled: false, downloadBytes: 5861029, gainDb: -1.8 },
  hugh: { id: 'hugh', label: 'Hugh (UK, male)', accent: 'uk', gender: 'male', bundled: false, downloadBytes: 4785954, gainDb: -1.8 },
};

export const TTS_MODELS = {
  paradee: {
    label: 'Paradee (tiny)',
    note: 'instant offline voice on any computer, no GPU needed; Heart is built in, nine more voices optional (English)',
    repo: 'kriya-local/paradee-voices',
    bundled: true,
    featured: true,
    kind: 'paradee',
    rate: 24000,
    dtype: { webgpu: 'pdn', wasm: 'pdn' },
    files: { all: [] },
    mb: { webgpu: 0, wasm: 0 },
    ramMb: { webgpu: 15, wasm: 15 },
    licence: 'Apache-2.0 (Paradee-8M v1.1 by Sahil Mahendrakar, Kokoro-82M by hexgrad, Phonon-31m-en by Gradium, misaki; no eSpeak NG)',
    languageNote: 'English only (other languages keep their current voice)',
    voices: Object.fromEntries(Object.values(PARADEE_VOICES).map((v) => [v.id, v.label])),
  },
  'kitten-nano': {
    label: 'Kitten TTS nano',
    tier: 'light',
    note: 'tiny and quick on any computer, no GPU needed (English)',
    repo: 'KittenML/kitten-tts-2-nano',
    kind: 'kitten',
    rate: 24000,
    dtype: { webgpu: 'int8', wasm: 'int8' },
    files: { all: ['config.json', 'vocab.json', 'voices_en.npz', 'kitten_tts_2_nano_en.onnx'] },
    mb: { webgpu: 23, wasm: 23 },
    ramMb: { webgpu: 300, wasm: 300 },
    licence: 'Apache-2.0',
    languageNote: 'English only',
    voices: { eleanor: 'Eleanor (female)', jasper: 'Jasper (male)', bella: 'Bella (female)', bruno: 'Bruno (male)', luna: 'Luna (female)', leo: 'Leo (male)' },
  },
  'supertonic-3': {
    label: 'Supertonic 3',
    tier: 'standard',
    note: 'natural and fast with a GPU; 31 languages incl. Hindi (without a GPU, Kitten speaks instead)',
    repo: 'Supertone/supertonic-3',
    kind: 'supertonic',
    rate: 44100,
    needsGpu: true,
    fallback: 'kitten-nano',
    dtype: { webgpu: 'fp32', wasm: 'fp32' },
    files: { all: ['LICENSE', 'onnx/tts.json', 'onnx/unicode_indexer.json', 'onnx/duration_predictor.onnx', 'onnx/text_encoder.onnx', 'onnx/vector_estimator.onnx', 'onnx/vocoder.onnx', 'voice_styles/F1.json', 'voice_styles/F2.json', 'voice_styles/M1.json', 'voice_styles/M2.json'] },
    mb: { webgpu: 399, wasm: 399 },
    ramMb: { webgpu: 1000, wasm: 1000 },
    licence: 'OpenRAIL-M (use restrictions: say it is AI speech, no impersonation)',
    languageNote: 'Speaks English here (the model has 31 languages, Hindi too)',
    voices: { F1: 'F1 (female)', F2: 'F2 (female)', M1: 'M1 (male)', M2: 'M2 (male)' },
  },
  'zonos3-mini': {
    label: 'ZONOS3-Mini',
    tier: 'high',
    note: 'the most natural, expressive voices; for a strong GPU (it loads in ~30 s from the cache, then streams)',
    repo: 'Zyphra/ZONOS3-Mini',
    kind: 'zonos',
    rate: 44100,
    needsGpu: true,
    fallback: 'kitten-nano',
    dtype: { webgpu: 'q', wasm: 'q' },
    // Its engine fetches what it needs under web/ (the folders for plain speech; cloning and editing are left out).
    files: { all: ['web/backbone/', 'web/zac/', 'web/voices/', 'web/laci/', 'web/companions/', 'web/edit/*.json', 'web/aligner/*.json'] },
    mb: { webgpu: 942, wasm: 942 },
    ramMb: { webgpu: 460, wasm: 460 },
    licence: 'Apache-2.0 (weights), MIT (engine)',
    languageNote: 'Speaks English here (81 voices, Hindi ones too)',
    voices: { default_de4d191ca7574982: 'Savannah (US, female)' },
  },
  kokoro: {
    label: 'Kokoro-82M',
    note: 'natural English voices (US and UK); slower here than Supertonic',
    repo: 'onnx-community/Kokoro-82M-v1.0-ONNX',
    kind: 'kokoro',
    rate: 24000,
    dtype: { webgpu: 'fp32', wasm: 'q8' },
    mb: { webgpu: 326, wasm: 92 },
    ramMb: { webgpu: 1250, wasm: 370 },
    licence: 'Apache-2.0 (its pronunciation, eSpeak NG, is GPL-3.0: not shipped, downloaded on first use)',
    languageNote: 'English (US and UK)',
    voices: { af_heart: 'Heart (US, female)', af_bella: 'Bella (US, female)', am_michael: 'Michael (US, male)', am_fenrir: 'Fenrir (US, male)', bf_emma: 'Emma (UK, female)', bm_george: 'George (UK, male)' },
  },
};
export const DEFAULT_TTS = 'supertonic-3';

export const VAD_MODEL = { repo: 'onnx-community/silero-vad', kind: 'vad', dtype: { wasm: 'fp32' }, mb: { wasm: 2.2 } };

/**
 * A Hugging Face file URL of a repo the catalogue knows by a Kriya name → the same file in the Hugging Face repo that
 * has it (ups: the server's voice status `upstream`, server/voicemodels.ts UPSTREAM_REPOS). Other URLs stay.
 */
export function upstreamUrl(url, ups) {
  const m = String(url).match(/^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/(resolve\/.*)$/);
  return m && ups?.[m[1]] ? `https://huggingface.co/${ups[m[1]]}/${m[2]}` : url;
}

/** A Hugging Face file URL at the pinned revision (libraries ask for "main" when they aren't told one). */
export function pinUrl(url, revs) {
  const m = String(url).match(/^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve\/main\/(.*)$/);
  return m && revs?.[m[1]] ? `https://huggingface.co/${m[1]}/resolve/${revs[m[1]]}/${m[2]}` : url;
}

// The file name suffix of each ONNX dtype (Transformers.js: model_q4.onnx, model_quantized.onnx for q8…).
const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', int8: '_int8', uint8: '_uint8', q4: '_q4', q4f16: '_q4f16', bnb4: '_bnb4' };
const CONFIGS = ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json'];

/** The files of a model a browser fetches on this device (dtype key), for the server's mirror to have ready. */
export function modelFiles(model, device) {
  if (model.bundled) return [];
  const dt = model.dtype[device] ?? model.dtype.wasm;
  if (model.kind === 'vad') return ['onnx/model.onnx'];
  if (model.kind === 'kokoro') return ['config.json', 'tokenizer.json', 'tokenizer_config.json', `onnx/model${SUFFIX[dt]}.onnx`, ...Object.keys(model.voices).map((v) => `voices/${v}.bin`)];
  if (model.kind === 'tdt') return model.files.all;
  if (model.kind === 'moonshine' || model.kind === 'whisper') return [...CONFIGS, `onnx/encoder_model${SUFFIX[dt.encoder_model]}.onnx`, `onnx/decoder_model_merged${SUFFIX[dt.decoder_model_merged]}.onnx`];
  return model.files?.[device] ?? model.files?.all ?? [];
}

/** The TTS model that actually speaks on this device: a GPU-only one falls back where there is no WebGPU; English-only Paradee keeps the default for other languages. */
export const ttsFor = (id, device, language = 'en') => {
  if (id === 'paradee' && language && language !== 'en') return ttsFor(DEFAULT_TTS, device, language);
  const m = TTS_MODELS[id] ?? TTS_MODELS[DEFAULT_TTS];
  return m.needsGpu && device !== 'webgpu' && m.fallback ? m.fallback : TTS_MODELS[id] ? id : DEFAULT_TTS;
};

// ---------------------------------------------------------------- text for the speech models

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** 1234 → "one thousand two hundred thirty-four" (to the trillions; Indian lakh/crore not used: the models say these). */
export function numberWords(n) {
  if (!Number.isFinite(n)) return String(n);
  if (n < 0) return `minus ${numberWords(-n)}`;
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '');
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ''}`;
  for (const [v, w] of [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]) {
    if (n >= v) return `${numberWords(Math.floor(n / v))} ${w}${n % v ? ` ${numberWords(n % v)}` : ''}`;
  }
  return String(n);
}
const ORD = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
const ordinal = (n) => {
  const w = numberWords(n);
  const m = w.match(/(\w+)$/);
  const last = m[1];
  return w.slice(0, -last.length) + (ORD[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`));
};
const digits = (s) => [...s].map((d) => ONES[Number(d)]).join(' ');

/**
 * Text as a speech model without its own normalizer says it (Supertonic, ZONOS3, Kitten): numbers, times, money,
 * percentages, ordinals and a few symbols in words. "10:30" → "ten thirty", "₹2,500" → "two thousand five hundred
 * rupees", "12%" → "twelve percent", "3rd" → "third", "4.5" → "four point five".
 */
export function speakable(text) {
  return String(text ?? '')
    .replace(/\b(\d{1,2}):(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?/gi, (_, h, m, ap) => `${numberWords(Number(h))}${m === '00' ? (ap ? '' : " o'clock") : Number(m) < 10 ? ` oh ${numberWords(Number(m))}` : ` ${numberWords(Number(m))}`}${ap ? ` ${ap.replace(/\./g, '').toLowerCase() === 'am' ? 'a m' : 'p m'}` : ''}`)
    .replace(/([₹$€£])\s?(\d+(?:,\d+)*(?:\.\d+)?)(?:\s?(k|m|bn|lakh|crore)\b)?/gi, (_, c, n, mult) => `${n} ${mult ? `${{ k: 'thousand', m: 'million', bn: 'billion' }[mult.toLowerCase()] ?? mult} ` : ''}${{ '₹': 'rupees', $: 'dollars', '€': 'euros', '£': 'pounds' }[c]}`)
    .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_, n) => ordinal(Number(n)))
    .replace(/(\d[\d,]*)(?:\.(\d+))?\s?%/g, (_, n, d) => `${n}${d ? `.${d}` : ''} percent`)
    .replace(/\b\d{1,3}(?:,\d{2,3})+\b/g, (n) => n.replace(/,/g, ''))
    .replace(/\b(\d+)\.(\d+)\b/g, (_, a, b) => `${numberWords(Number(a))} point ${digits(b)}`)
    .replace(/\b\d{7,}\b/g, (n) => digits(n)) // phone numbers, ids: digit by digit
    .replace(/\b\d+\b/g, (n) => numberWords(Number(n)))
    .replace(/&/g, ' and ')
    .replace(/@/g, ' at ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A rough pronunciation (Kitten's IPA) of a word its dictionaries don't have: a name, mostly. Short all-capitals
 * words are spelt (TSV); the rest is read by letter rules that suit Indian and English names (Kriya → kɹˈijə).
 */
export function guessPhonemes(word, letter = (c) => c) {
  if (/^[A-Z]{2,4}$/.test(word)) return [...word.toLowerCase()].map(letter).join(' ');
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  const rules = [
    ['sh', 'ʃ'], ['ch', 'ʧ'], ['th', 't'], ['ph', 'f'], ['kh', 'k'], ['bh', 'b'], ['dh', 'd'], ['gh', 'ɡ'], ['ng', 'ŋ'], ['ck', 'k'],
    ['aa', 'ɑ'], ['ee', 'i'], ['oo', 'u'], ['ai', 'aɪ'], ['au', 'ɔ'], ['ou', 'aʊ'], ['ea', 'i'],
    ['a', 'ʌ'], ['e', 'ɛ'], ['i', 'i'], ['o', 'o'], ['u', 'u'], ['y', 'j'], ['c', 'k'], ['j', 'ʤ'], ['q', 'k'], ['x', 'ks'], ['r', 'ɹ'], ['g', 'ɡ'],
  ];
  let out = '';
  let stressed = false;
  while (w) {
    // "ay" is a diphthong only before a consonant or at the end (Ayan: a-y-a, "Jay": eɪ).
    const [g, p] = /^ay(?![aeiou])/.test(w) ? ['ay', 'eɪ'] : (rules.find(([g]) => w.startsWith(g)) ?? [w[0], w[0]]);
    w = w.slice(g.length);
    const vowel = /[ʌɛiouɑɔ]|aɪ|eɪ|aʊ/.test(p);
    // A final "a" is a schwa (Kriya, Sharma); the first vowel takes the stress.
    const ph = g === 'a' && !w ? 'ə' : g === 'y' && !w ? 'i' : p;
    out += vowel && !stressed ? ((stressed = true), `ˈ${ph}`) : ph;
  }
  return out;
}

/** Whisper's languages Kriya offers to choose (Whisper hears ~100; these are the likely ones here). '' = English. */
export const WHISPER_LANGUAGES = { en: 'English', hi: 'Hindi', kn: 'Kannada', ta: 'Tamil', te: 'Telugu', ml: 'Malayalam', mr: 'Marathi', bn: 'Bengali', gu: 'Gujarati' };

/**
 * Which device runs the models. choice 'auto' | 'webgpu' | 'wasm'; gpu: {architecture, vendor, f16} of the WebGPU
 * adapter, or null when there is none. A software adapter (SwiftShader) is slower than WASM: auto skips it.
 */
export function pickDevice(choice, gpu) {
  const software = !!gpu && /swiftshader|llvmpipe|software/i.test(`${gpu.architecture ?? ''} ${gpu.vendor ?? ''} ${gpu.description ?? ''}`);
  if (choice === 'wasm' || !gpu) return 'wasm';
  if (choice === 'webgpu') return 'webgpu';
  return software ? 'wasm' : 'webgpu';
}

/**
 * The WebGPU adapter: the high-performance one, else any. (Some drivers answer null to powerPreference
 * 'high-performance' and give the GPU to a plain request: the NVIDIA GB10 under Chromium's Vulkan backend.)
 */
export async function gpuAdapter(g) {
  if (!g) return null;
  return (await g.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)) ?? (await g.requestAdapter().catch(() => null));
}

/** The dtype key a model loads with on this device ('webgpu-nof16' when the GPU has no shader-f16 and the model has one). */
export const dtypeKey = (model, device, f16 = true) => (device === 'webgpu' && !f16 && model.dtype['webgpu-nof16'] ? 'webgpu-nof16' : device);

/**
 * "Recommended for this computer": a tier ('light' | 'standard' | 'high') for speech-to-text and for speech. What the
 * browser says (a WebGPU adapter, navigator.deviceMemory, which never says more than 8) and the RAM the user picked
 * (ramGb: 8, 16, 32, 64; null when not given). High needs a real GPU and 16 GB+ (or a strong-looking one when the RAM
 * isn't given); light is for no GPU with little memory.
 */
export function recommend({ gpu, deviceMemory, ramGb }) {
  const realGpu = !!gpu && pickDevice('auto', gpu) === 'webgpu';
  const ram = ramGb ?? deviceMemory ?? null;
  // A laptop's integrated GPU (Intel; Apple's counts as strong) shares the RAM and is slower: High needs 32 GB there.
  const integrated = !!gpu && /intel/i.test(`${gpu.vendor ?? ''} ${gpu.architecture ?? ''}`);
  let tier = 'standard';
  if (ram !== null && ram < 8) tier = 'light';
  else if (realGpu && (ramGb ? ramGb >= (integrated ? 32 : 16) : !integrated && suggestHighAccuracy({ gpu, deviceMemory, maxBufferSize: gpu.maxBufferSize }))) tier = 'high';
  return { tier, realGpu, integrated, ram };
}

/**
 * Should Settings suggest the high-accuracy model? Only with a real GPU and a machine that looks strong: 16 GB+
 * (navigator.deviceMemory says at most 8, so 8 counts as "8 or more") and a GPU that takes 2 GB+ buffers. Still a
 * suggestion: Moonshine base stays the default.
 */
export function suggestHighAccuracy({ gpu, deviceMemory, maxBufferSize }) {
  if (!gpu || pickDevice('auto', gpu) !== 'webgpu') return false;
  return (deviceMemory ?? 0) >= 8 && (maxBufferSize ?? 0) >= 2 ** 31 && !!gpu.f16;
}

// ---------------------------------------------------------------- spoken replies, a sentence at a time

const ABBREV = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|No|approx)|\b[A-Z])\.$/;

/**
 * A reply cut into sentences, so the first one is spoken while the rest is made. Short sentences join the next one
 * (fewer gaps); a very long one is cut at a comma or a space near maxChars.
 */
export function splitSentences(text, { minChars = 24, maxChars = 260 } = {}) {
  const plain = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!plain) return [];
  const raw = [];
  let start = 0;
  const re = /[.!?…]+["')\]]*(?=\s+|$)|[;:](?=\s)|\n/g;
  for (const m of plain.matchAll(re)) {
    const end = m.index + m[0].length;
    const piece = plain.slice(start, end);
    if (/[.]$/.test(m[0]) && ABBREV.test(piece)) continue; // "Dr." is not an end
    if (/\d\.$/.test(piece) && /^\d/.test(plain.slice(end).trimStart())) continue; // 3.5
    raw.push(piece.trim());
    start = end;
  }
  if (start < plain.length) raw.push(plain.slice(start).trim());
  const out = [];
  for (const s of raw.filter(Boolean)) {
    for (const part of cutLong(s, maxChars)) {
      if (out.length && out[out.length - 1].length < minChars && out[out.length - 1].length + part.length < maxChars) out[out.length - 1] += ` ${part}`;
      else out.push(part);
    }
  }
  return out;
}

/**
 * Low-latency spoken replies (B1): the first chunk is what the listener waits for, so a long first sentence is cut
 * at a clause (after a comma, semicolon, colon or dash, or before "and", "but", "so", "because", "which") between
 * minChars and maxChars (else the first one up to 1.6 × maxChars), and synthesis starts on that alone. [sentence] when
 * there is no such clause.
 * server/voice.ts firstClause is the same function (the server's parts); test/voicestream.test.ts checks they agree.
 */
export function firstClause(s, { minChars = 16, maxChars = 70 } = {}) {
  if (s.length <= maxChars) return [s];
  let at = -1;
  for (const m of s.matchAll(/[,;:\u2014\u2013](?=\s)|\s(?=(?:and|but|so|because|which)\s)/g)) {
    const end = m.index + m[0].length;
    if (end < minChars) continue;
    // The last break that fits; else the first one up to 1.6 times as far (still well short of the sentence).
    if (end <= maxChars || (at < 0 && end <= maxChars * 1.6 && s.length - end >= minChars)) at = end;
    if (end > maxChars) break;
  }
  if (at < 0) return [s];
  const head = s.slice(0, at).trim();
  const rest = s.slice(at).trim();
  return rest ? [head, rest] : [s];
}

/** splitSentences, with the first sentence cut at a clause (firstClause) so the first audio comes sooner. */
export function speechChunks(text, opts = {}) {
  const parts = splitSentences(text, opts);
  if (!parts.length) return parts;
  return [...firstClause(parts[0], opts.first), ...parts.slice(1)];
}

function cutLong(s, maxChars) {
  const out = [];
  while (s.length > maxChars) {
    let at = s.lastIndexOf(', ', maxChars);
    if (at < maxChars / 2) at = s.lastIndexOf(' ', maxChars);
    if (at <= 0) at = maxChars;
    out.push(s.slice(0, at + 1).trim());
    s = s.slice(at + 1).trim();
  }
  if (s) out.push(s);
  return out;
}

// ---------------------------------------------------------------- long takes in pieces

/**
 * Where to cut 16 kHz mono audio into pieces of at most maxS seconds: at the quietest 200 ms in the last third of
 * each piece, a pause between words. Returns sample offsets: [0, cut…, length].
 */
export function cutPieces(audio, rate = 16000, maxS = 20) {
  const max = Math.floor(maxS * rate);
  const cuts = [0];
  if (audio.length <= max) return [0, audio.length];
  const frame = Math.round(rate / 50); // 20 ms
  const win = 10; // 200 ms
  let start = 0;
  while (audio.length - start > max) {
    const lo = start + Math.floor((max * 2) / 3);
    const hi = start + max - win * frame;
    let best = hi;
    let bestE = Infinity;
    for (let f = lo; f <= hi; f += frame) {
      let e = 0;
      for (let i = f; i < f + win * frame; i += 4) e += audio[i] * audio[i];
      if (e < bestE) (bestE = e), (best = f);
    }
    const cut = best + Math.floor((win * frame) / 2);
    cuts.push(cut);
    start = cut;
  }
  cuts.push(audio.length);
  return cuts;
}

/** Hallucination guard: Moonshine needs a token budget from the audio's length (about 6 tokens a second of speech). */
export const moonshineMaxTokens = (samples, rate = 16000) => Math.min(448, Math.ceil((samples / rate) * 7) + 10);

// ---------------------------------------------------------------- Whisper's vocabulary prompt

/**
 * The text Whisper gets as its "previous text" (the decoder prompt, <|startofprev|>): the user's words, so it spells
 * names the way they are written. Whisper takes up to 223 prompt tokens; this keeps it to about maxChars characters
 * (roughly a token per 3–4 characters), names first.
 */
export function whisperPromptText(words, maxChars = 360) {
  const seen = new Set();
  const out = [];
  let len = 0;
  for (const w of words ?? []) {
    const t = String(w ?? '').replace(/\s+/g, ' ').trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    if (len + t.length + 2 > maxChars) break;
    seen.add(t.toLowerCase());
    out.push(t);
    len += t.length + 2;
  }
  return out.length ? `${out.join(', ')}.` : '';
}

/** Whisper sometimes says the prompt back on silence: drop a transcript that is only the prompt (or a piece of it). */
export function promptEcho(text, prompt) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const t = norm(text);
  return !!t && !!prompt && t.split(' ').length >= 2 && norm(prompt).includes(t);
}

// ---------------------------------------------------------------- the VAD's turn-taking

/**
 * Turn-taking from the VAD's speech probability, one 32 ms frame (512 samples at 16 kHz) at a time. A turn starts
 * after startFrames frames above `on`; it ends after silenceMs below `off` once at least minSpeechMs was heard.
 * step(p, db) returns 'start', 'end' or null.
 *
 * minDb (Settings → Voice & speech → "Minimum mic level to start listening", micLevel() below): when set, a turn
 * starts only when the VAD says speech AND the frame's level (db, dBFS) is at or above it, both for holdMs in a row,
 * so steady background noise the VAD takes for speech doesn't start a take. null (the default): the level is not
 * looked at, exactly as before. Only the start is gated: a turn under way ends on the VAD alone.
 */
export class VadGate {
  constructor({ on = 0.5, off = 0.35, startFrames = 3, silenceMs = 900, minSpeechMs = 300, frameMs = 32, minDb = null, holdMs = MIC_HOLD_MS } = {}) {
    Object.assign(this, { on, off, startFrames, frameMs, holdMs, silenceFrames: Math.ceil(silenceMs / frameMs), minSpeechFrames: Math.ceil(minSpeechMs / frameMs) });
    this.setMinDb(minDb);
    this.reset();
  }
  /** Change the threshold at once (null: off), e.g. when the user moves the slider in another tab. */
  setMinDb(db) {
    this.minDb = typeof db === 'number' && Number.isFinite(db) ? db : null;
    this.needFrames = this.minDb === null ? this.startFrames : Math.max(this.startFrames, Math.ceil(this.holdMs / this.frameMs));
  }
  reset() {
    this.speaking = false;
    this.above = 0;
    this.below = 0;
    this.speech = 0;
  }
  step(p, db = 0) {
    if (!this.speaking) {
      const loud = this.minDb === null || (typeof db === 'number' && db >= this.minDb);
      this.above = p >= this.on && loud ? this.above + 1 : 0;
      if (this.above >= this.needFrames) {
        this.speaking = true;
        this.speech = this.above;
        this.below = 0;
        return 'start';
      }
      return null;
    }
    if (p >= this.off) {
      this.speech++;
      this.below = 0;
      return null;
    }
    this.below++;
    if (this.below >= this.silenceFrames && this.speech >= this.minSpeechFrames) {
      this.reset();
      return 'end';
    }
    return null;
  }
}

// ---------------------------------------------------------------- the mic level (the hands-free start threshold)

/** How long the level must stay above the threshold, together with the VAD, before a take starts. */
export const MIC_HOLD_MS = 200;
/** The slider's range in dBFS; its lowest stop means off. */
export const MIC_DB_MIN = -70;
export const MIC_DB_MAX = -20;
export const MIC_DB_FLOOR = -100;
/** The level of a block of float samples as dBFS of its RMS (a full-scale sine is -3 dB; silence is MIC_DB_FLOOR). */
export function dbfs(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return rms > 0 ? Math.max(MIC_DB_FLOOR, 20 * Math.log10(rms)) : MIC_DB_FLOOR;
}
/** The saved threshold as stored (localStorage), or null for off. Anything not a number in the range is off. */
export function parseMicDb(v) {
  if (v === null || v === undefined || v === '' || v === 'off') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > MIC_DB_MIN && n <= MIC_DB_MAX ? Math.round(n) : null;
}
/**
 * Calibrate: the levels of a few seconds of room noise (dBFS per frame) → a threshold a margin above the loud end of
 * the noise (its 95th percentile), within the slider's range.
 */
export function calibrateMicDb(levels, marginDb = 8) {
  const xs = levels.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const p95 = xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))];
  return Math.min(MIC_DB_MAX, Math.max(MIC_DB_MIN + 1, Math.round(p95 + marginDb)));
}

/** Linear resampling of mono float audio (the mic's 48 kHz to the models' 16 kHz). */
export function resample(input, from, to) {
  if (from === to) return input;
  const n = Math.floor((input.length * to) / from);
  const out = new Float32Array(n);
  const r = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * r;
    const a = Math.floor(x);
    const b = Math.min(input.length - 1, a + 1);
    out[i] = input[a] + (input[b] - input[a]) * (x - a);
  }
  return out;
}

/** 16-bit PCM WAV of mono float audio (what the TTS makes, for an <audio> element). */
export function wavBytes(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const dv = new DataView(buf);
  const w = (p, s) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(p + i, s.charCodeAt(i));
  };
  w(0, 'RIFF');
  dv.setUint32(4, 36 + samples.length * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, 'data');
  dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

// ---------------------------------------------------------------- numbers said as words → digits (0.4.9 V5)

const DIGIT = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEEN = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS_W = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALE = { thousand: 1e3, million: 1e6, billion: 1e9 };
const ORDINAL = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90, hundredth: 100, thousandth: 1000 };
const isNumWord = (w) => w in DIGIT || w in TEEN || w in TENS_W || w === 'hundred' || w in SCALE || w in ORDINAL;
const ordSuffix = (n) => (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');

/** 1–99 at ws[i] ("twenty five", "twelve", "seven", "twenty fifth"): {v, j, ord} or null. */
function tensAt(ws, i) {
  const w = ws[i];
  if (w in TENS_W) {
    const n = ws[i + 1];
    if (n in DIGIT && DIGIT[n] > 0) return { v: TENS_W[w] + DIGIT[n], j: i + 2 };
    if (n in ORDINAL && ORDINAL[n] < 10) return { v: TENS_W[w] + ORDINAL[n], j: i + 2, ord: true };
    return { v: TENS_W[w], j: i + 1 };
  }
  if (w in TEEN) return { v: TEEN[w], j: i + 1 };
  if (w in DIGIT) return { v: DIGIT[w], j: i + 1 };
  if (w in ORDINAL && ORDINAL[w] < 100) return { v: ORDINAL[w], j: i + 1, ord: true };
  return null;
}
/** Under 1000 at ws[i] ("two hundred and fifty", "one hundred", "forty two"). */
function groupAt(ws, i) {
  if (ws[i] in DIGIT && DIGIT[ws[i]] > 0 && (ws[i + 1] === 'hundred' || ws[i + 1] === 'hundredth')) {
    if (ws[i + 1] === 'hundredth') return { v: DIGIT[ws[i]] * 100, j: i + 2, ord: true };
    let j = i + 2;
    const and = ws[j] === 'and' && tensAt(ws, j + 1) ? 1 : 0;
    const t = tensAt(ws, j + and);
    if (t && t.v > 0) return { v: DIGIT[ws[i]] * 100 + t.v, j: t.j, ord: t.ord };
    return { v: DIGIT[ws[i]] * 100, j };
  }
  return tensAt(ws, i);
}
/** A whole number at ws[i]: groups with thousand / million / billion, a decimal ("one point five"). */
function cardinalAt(ws, i) {
  let g = groupAt(ws, i);
  if (!g) return null;
  let total = 0;
  let j = g.j;
  let ord = g.ord;
  while (!ord && ws[j] in SCALE) {
    total += g.v * SCALE[ws[j]];
    j++;
    const next = ws[j] === 'and' ? groupAt(ws, j + 1) : groupAt(ws, j);
    if (!next) return { v: total, j, ord: false, words: j - i };
    g = next;
    j = next.j;
    ord = next.ord;
  }
  total += g.v;
  if (!ord && ws[j] === 'point' && ws[j + 1] in DIGIT) {
    let k = j + 1;
    let frac = '';
    while (ws[k] in DIGIT) frac += DIGIT[ws[k++]];
    return { v: `${total}.${frac}`, j: k, ord: false, words: k - i };
  }
  return { v: total, j, ord, words: j - i };
}

/**
 * Numbers a model said as words, as digits, where it is safe (Parakeet 110M writes "twenty five", "six three one
 * three two nine"): "twenty five" → "25", "two hundred and fifty" → "250", "nineteen ninety five" → "1995", "the
 * twenty fifth" → "the 25th", "twenty five percent" → "25%", "one point five" → "1.5", three or more digits said one by
 * one (a PIN, a phone number) → "631329". Left as words: a single number under ten ("one of them", "three kids"), "a
 * hundred", ordinals under ten ("first"), two digits said apart, and numbers next to numbers it can't join ("five
 * thirty"). Punctuation ends a number. Case and everything else stay as they are.
 */
export function spokenNumbers(text) {
  const src = String(text ?? '');
  // Words, and the text between them; a run of number words is only joined across spaces and hyphens.
  const toks = [...src.matchAll(/[A-Za-z]+|[^A-Za-z]+/g)].map((m) => m[0]);
  const out = [];
  let k = 0;
  while (k < toks.length) {
    const t = toks[k];
    if (!/^[A-Za-z]/.test(t) || !isNumWord(t.toLowerCase())) {
      out.push(t);
      k++;
      continue;
    }
    // The run: number words (and "and", "point", "percent" inside it) joined by spaces or hyphens.
    const run = [k];
    let e = k;
    while (e + 2 < toks.length && /^[ \-]+$/.test(toks[e + 1]) && /^[A-Za-z]/.test(toks[e + 2])) {
      const w = toks[e + 2].toLowerCase();
      if (!(isNumWord(w) || w === 'and' || w === 'point' || w === 'percent')) break;
      run.push(e + 2);
      e += 2;
    }
    const ws = run.map((x) => toks[x].toLowerCase());
    // "and" / "point" / "percent" at its end aren't part of it.
    while (ws.length && ['and', 'point'].includes(ws.at(-1))) (ws.pop(), run.pop());
    // The pieces: {text: digits, or null to keep the words; i, n: the words it covers}.
    const said = [];
    let i = 0;
    while (i < ws.length) {
      // Three or more single digits said one by one: a code or a phone number.
      let d = i;
      while (ws[d] in DIGIT) d++;
      if (d - i >= 3) {
        said.push({ text: ws.slice(i, d).map((w) => DIGIT[w]).join(''), i, n: d - i });
        i = d;
        continue;
      }
      // A year said in two halves: "nineteen ninety five", "twenty twenty six".
      const a = tensAt(ws, i);
      const b = a && !a.ord && a.v >= 11 && a.v <= 20 && ws[a.j] !== 'hundred' && !(ws[a.j] in SCALE) ? tensAt(ws, a.j) : null;
      if (b && !b.ord && b.v >= 10 && !isNumWord(ws[b.j] ?? '')) {
        said.push({ text: `${a.v}${b.v}`, i, n: b.j - i });
        i = b.j;
        continue;
      }
      const c = cardinalAt(ws, i);
      if (!c) {
        said.push({ text: null, i, n: 1 }); // "and", "percent", "point" on their own
        i++;
        continue;
      }
      const pct = ws[c.j] === 'percent';
      const v = Number(c.v);
      // Safe: ten or more, more than one word ("one hundred", "one point five"), or a percentage.
      const safe = pct || c.words > 1 || v >= 10;
      said.push({ text: safe ? `${c.v}${c.ord ? ordSuffix(v) : ''}${pct ? '%' : ''}` : null, i, n: c.j - i + (pct ? 1 : 0), num: true });
      i = c.j + (pct ? 1 : 0);
    }
    // Numbers next to numbers it couldn't join ("five thirty", "two three"): all left as said.
    const mixed = said.filter((x) => x.num).length > 1;
    said.forEach((x, n) => {
      const from = run[x.i];
      const to = run[x.i + x.n - 1];
      if (n) out.push(toks.slice(run[said[n - 1].i + said[n - 1].n - 1] + 1, from).join(''));
      out.push(x.text !== null && !mixed ? x.text : toks.slice(from, to + 1).join(''));
    });
    k = run.at(-1) + 1;
  }
  return out.join('');
}
