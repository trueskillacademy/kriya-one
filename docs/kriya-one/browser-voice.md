# Kriya One: voice in the browser

Kriya One's default voice mode (since the founder's call on 28 Nov 2026: "rather than a sidecar, run ASR and TTS on
WebGPU in the browser of the machine itself"). Speech-to-text, speech and the turn-taking VAD run **in the browser
the user opens Kriya One in**, on WebGPU where there is a real GPU and on WASM where there isn't. No voice servers,
no sidecar container, nothing said leaves the computer.

Settings → Voice (and the /setup Voice step) offer three modes: **In this browser (default)**, **Voice servers** (the
Kriya speech protocol URLs, as before) and **Off**.

## The models

Speech has three tiers; speech-to-text has five English choices, lightest first (`ASR_CHOICES`): Moonshine tiny,
**Moonshine base**, **Parakeet 110M** (the standard on a PC since 0.4.9), Fluid Speech Mini and Parakeet Ultra, with **Automatic** above them, the default for
a new install since 0.4.8. The user picks, with a "Recommended for this computer" badge; Supertonic 3 is the speech
default.

| | Light | Standard | High |
|---|---|---|---|
| Speech-to-text | Moonshine tiny, **Moonshine base** (English; no GPU needed), **Parakeet 110M** (English, ~100 MB, WebGPU or WASM) | Fluid Speech Mini (English, WebGPU, ~300 MB) | Parakeet Ultra (English, WebGPU, ~500 MB) |
| Speech | Kitten TTS 2 nano (English, WASM) | **Supertonic 3** (WebGPU; 31 languages) | ZONOS3-Mini (WebGPU, Zyphra's own engine) |

Also offered under "More models": Whisper base and Whisper large-v3-turbo (the vocabulary as a prompt, many languages)
and Kokoro-82M. A GPU-only speech model gives way to Kitten nano on a browser without WebGPU (`ttsFor`). VAD: Silero
VAD (2 MB, WASM).

### Speech-to-text: Automatic and the recommendation (0.4.8)

`asr: 'auto'` (`DEFAULT_ASR`) means "the model recommended for this browser", worked out in each browser
(`recommendAsr()` in `web/browservoicelib.js`, `recommendHere()` / `asrModel()` in `web/browservoice.js`), so a phone
and a desktop on the same install each get what suits them:

- **The GPU tier** (0.4.10, G1): `gpuTier()` in `web/browservoicelib.js` rates this browser's GPU **none / weak / mid
  / strong** from more than one number: the adapter (`web/gpucheck.js` `adapterProfile()`: vendor and architecture,
  the fallback adapter, `shader-f16`, `maxBufferSize`, `maxStorageBufferBindingSize`), the quick self-test
  (`gpuBench()`), a ~3.5 s **sustained check** (`sustainedCheck()`: the same matmul kept busy two batches deep, with
  the page's frame times measured before and during, and the first and last thirds compared for throttling), the RAM
  (what the user says under Advanced, else `navigator.deviceMemory`), and real takes (Parakeet 110M slow or broken
  here). Sustained throughput < 250 GFLOP/s is weak, < 800 mid, else strong (measured: the desk's Intel UHD, i3-1215U,
  98; NVIDIA GB10 2,250–2,380; SwiftShader 1). Then each signal can only lower it: older integrated Intel graphics
  (`gen-*`, `gen-12lp`: HD, UHD, Iris Xe) are weak unless they sustain 250+ with 16 GB+ said; other integrated
  graphics are at most mid; frame p95 33 ms over the page's own, or 20 % of frames over 50 ms, while loaded is weak
  (17 ms / 5 %: at most mid); the last third under 60 % of the first is at most mid; under 8 GB of RAM is weak; strong
  needs 16 GB+ known (except on a discrete GPU) and 1 GiB buffers. Without the sustained check the quick self-test
  rates it provisionally (strong only for a discrete or unified GPU ≥ 1,000); without either, weak (mid on a Mac).
  Settings → Voice and the setup's Voice step run the sustained check once per GPU and browser version (`gpuKey()`;
  `kriya-one.gpu-check`), say the result plainly ("This computer: integrated Intel graphics — light models only"),
  why under Advanced, with **Check again**; a heavy model's card says when it is too heavy here (still selectable).
  The capability API for heavy opt-in models: `gpuTierHere()` in `web/browservoice.js` (`{tier, name, line, reasons,
  offers, f16, …}`; `offers` is `['rumble-2-flash']` on a strong GPU) and `fitsHere(tier, {minTier, f16})`.
- **English** (0.4.9 V5; 0.4.10 the tier): **Parakeet 110M** (NVIDIA Parakeet TDT-CTC 110M, the int4 ONNX build by
  mewse, CC BY 4.0) on a **mid or strong** GPU; **Moonshine base** on a weak one (the self-test under
  `GPU_SELFTEST_GFLOPS`, 100, included), a software GPU, or where Parakeet 110M ran slowly or broke here. On a strong
  GPU heavy models are offered too, never picked. On 500 real Indian-English clips it had
  14.4 % WER against Moonshine base's 17.5 % (worse on Indian names). It says numbers as words: `spokenNumbers()`
  puts digits where it is safe ("twenty five" → "25", PIN codes, years, "25th", "25%"; single numbers under ten stay
  words). A user who chose a model keeps it. On a **Mac with Apple silicon** (`appleSilicon()`: `navigator.userAgentData.platform`
  or `navigator.platform` says macOS, and the WebGPU adapter's vendor is `apple`): Fluid Speech Mini. **Parakeet
  Ultra is never picked** (opt-in only, on every platform): on a non-Mac test box its ~500 MB on WebGPU was very slow
  and made the canvas pages jittery. Fluid Speech Mini is opt-in outside a Mac.
- **No real WebGPU** (none, or SwiftShader): Moonshine base (Whisper base when the language isn't English).
- **Real takes correct it**: each take of 2 s or more records its seconds per second of audio
  (`kriya-one.asr-speed`); Fluid Speech Mini that ran slower than 0.5 (`ASR_SLOW`) on a Mac isn't recommended again.
- **The slowness hint** (`slowAsr()`): a heavy model (`heavy: true`: Fluid Speech Mini, Parakeet Ultra) that runs
  here slower than 0.5, or whose take stalled (no answer after twice its length, 15 s at least: `kriya-one.asr-stall`),
  gets one line in Settings (**Use Moonshine base**) and once per page in the voice overlay after a take.
- **Heavy models load lazily**: the chat's page load warms the VAD and the speech model only (`warmVoice({lazyAsr})`);
  the first take loads speech-to-text. It previews every 3 s instead of 1.5 s while listening, and after
  `ASR_IDLE_MS` (2 min) without a take its ONNX sessions are released (`releaseAsr()`, the worker's `unload`); the next
  take loads it again from the browser's cache.
- **Not English** (the "Language you speak" setting): Whisper large-v3-turbo where the GPU carries it (a strong tier,
  or a mid one with fp16, a self-test ≥ 400 and 16 GB+ RAM), else Whisper base.
- A model that needs WebGPU on a browser without it gives way to Moonshine base (`asrFor`), unless **WASM** is chosen
  under Advanced (then it runs there, ~0.4 s per second of audio).

An install set up before 0.4.8 that never chose a model gets `moonshine-base` written once (`settleAsr` in
`server/one.ts`): it keeps what it had. Settings then says **A better speech-to-text model is available for this
computer** when the recommendation ranks higher (`betterAsr`: so at most Fluid Speech Mini, on a Mac; never Parakeet
Ultra), with **Use the recommended model** (Automatic).

### Parakeet Ultra and Fluid Speech Mini (ONNX Runtime Web directly)

Neither is a Transformers.js model: `web/asrnets.js` has their pure parts and `makeTdt` in `web/voiceworker.js` runs
them on the same ONNX Runtime Web Transformers.js uses (`ort` from `voicelibs.js`, 1.31): the log-mel of NeMo's
preprocessor (pre-emphasis, 512-point FFT of a 400-sample Hann, 128 slaney mels, per-mel normalisation; checked
against Fluid's `transcribe.py` to 5e-5), the encoder on WebGPU, and greedy TDT decoding (token and duration per step)
with the small prediction and joint networks on WASM (called ~20 times a second of audio). Parakeet Ultra's build
has one `decoder_joint` network (NeMo layout: `[1, 128, T]` in); Fluid Speech Mini's has a conv front end (run in
50-frame chunks, as its reference does), the encoder, the decoder and the joint (Hugging Face layout).

| | Repo @ revision | Licence | Download | Measured here |
|---|---|---|---|---|
| Parakeet Ultra | `ryusei-46/parakeet-ultra-ONNX-WebGPU` @ `9c2bb9be` (int4 encoder, no fp16 needed) | CC BY 4.0 | 497 MB | 0.30 s / 10 s (WebGPU), 4.3 s (WASM) |
| Fluid Speech Mini | `mosiah/fluid-speech-mini-onnx-webgpu` @ `4c63803a` (integer zero points for WebGPU; else `FluidVoice-Labs/fluid-speech-mini-onnx` @ `fc592620`) | CC BY 4.0 ("Fluid Speech Mini by FluidVoice. Built on NVIDIA Parakeet TDT 0.6B v3 and Moondream Parakeet Ultra.") | 299 MB | 0.49 s / 10 s (WebGPU), 4.2 s (WASM) |

Accuracy, headless Chromium on the build machine (GB10, WebGPU), 17 clips: 6 LibriSpeech (real speech), 4 English and
5 Indian-English sentences (names, places, rupees) from a TTS; WER after lower-casing and dropping punctuation:

| Model | LibriSpeech | English (TTS) | Indian English (TTS) | All English | s per 10 s |
|---|---|---|---|---|---|
| Moonshine base | 7.6 | 1.6 | 13.2 | 7.8 | 0.50 |
| Whisper base | 6.5 | 0.0 | 14.5 | 7.2 | 0.55 |
| Whisper large-v3-turbo | 4.1 | 0.0 | 2.6 | 2.9 | 1.54 |
| **Fluid Speech Mini** | 2.9 | 1.6 | 7.9 | 3.9 | 0.49 |
| **Parakeet Ultra** | 2.4 | 0.0 | 7.9 | 3.3 | 0.30 |

(0.4.8: the community build `kaptionai/rumble-2-flash-web` needs `shader-f16`, which the GB10 under Chromium/Vulkan
doesn't offer; it is not used. Kriya's own build, below, needs no f16.)

### Rumble-2-Flash (0.4.10 V6: opt-in, WebGPU only)

Reson8's **Rumble-2-Flash** (Apache-2.0, a Qwen3-ASR-0.6B fine-tune), converted to ONNX and quantised by Kriya (the
V6 job's build A: 4-bit encoder, 8-bit GQA decoder with an argmax output, int8 embedding table; 608 MB with the
tokenizer). On 500 real Indian-English clips: 10.85 % WER against Parakeet 110M's 14.6 % and Moonshine base's 17.5 %;
names 37 % wrong (Parakeet 110M 56 %), numbers 3.8 % (15 %). 0.52 s per 10 s of audio on a GB10, 0.84 s on an M4
MacBook Air (Chrome), with ~2–2.8 GB more memory.

- **Runs:** `web/rumbleasr.js` (log-mel, 8 s encoder windows, greedy decode with the K/V cache on the GPU, a byte-level
  BPE detokeniser for its `tokenizer.json`) in `web/voiceworker.js` `makeRumble`, on ONNX Runtime Web 1.31.1's **JSPI
  build** (`web/vendor/voice/ort-jspi/`, imported only when this model loads): the asyncify build every other model
  uses rejects 8-bit `MatMulNBits`. Its sessions and runs go through the worker's one-call-at-a-time queue.
- **Offered** (a card in Settings → Voice) only where WebAssembly JSPI (Chrome/Edge 137+) is and the GPU check rates
  this GPU **strong** (`gpuCapable`: `fitsHere(tier, { minTier: 'strong' })` on `gpuTier`'s result, page side
  `gpuTierHere()`; no WebGPU or a software adapter is tier none, and small buffers, too little RAM, jank, throttling or
  a slow Parakeet 110M all lower the tier). `GPU_STRONG_OFFERS` names it. **Opt-in:**
  never Automatic, never suggested as "better".
- **Falls back** to Parakeet 110M (then Moonshine base): without WebGPU (even with the CPU chosen: WASM takes 5–16 s
  per 10 s), on a GPU that isn't capable, once it ran slower than half real time here, and on any failure (its files
  missing, no JSPI, a lost GPU), said in plain words with the engine's words as detail.
- **Its files:** on Hugging Face as `trueskillacademy/rumble-2-flash-web` (0.4.12; `REVISIONS` pins its commit).
  The browser knows the repo by its Kriya name `kriya-local/rumble-2-flash-web` (web/ names no organisation:
  `test/brand.test.ts`); the server maps it (`UPSTREAM_REPOS` in `server/voicemodels.ts`) when its mirror downloads,
  and the voice status hands the map to browsers (`upstream`) for their direct fallback (`upstreamUrl`). A server's
  **local model folder** still comes first: `$KRIYA_MODEL_DIR/rumble-2-flash-web/`, by default
  `<data>/models/rumble-2-flash-web/` (`/agent/models/…` in the container), through the same `/voice-models/` route
  (`LOCAL_SOURCES`; served with the mirror off too, and then a file it lacks is a 404, never a download). The folder holds `encoder.onnx`, `decoder.onnx`,
  `embed_tokens.int8.bin`, `embed_scales.f32.bin`, `prompt_config.json`, `mel_filters.json`, `tokenizer.json`,
  `LICENSE` (Apache-2.0) and `README.md` (what was changed: converted and quantised).
- **Tested:** `test/rumbleasr.test.ts` (pure parts), `test/rumblecatalogue.test.ts` (gating, fallback, the local
  source), `test/rumble-webgpu-browser.test.ts` (headless Chromium on a GPU: `KRIYA_RUMBLE_DIR`, `KRIYA_RUMBLE_CLIPS`,
  `WEBGPU_CHROMIUM`), `test/rumble-settings-browser.test.ts` (the card).

## How it runs

- `web/browservoice.js` (the page): `transcribeBlob(blob)` and `ttsPart(text, i)`, which `web/voice.js` calls in place
  of `/api/voice/transcribe` and `/api/voice/tts` when `/api/voice/status` says `engine: 'browser'`. A take is PCM
  (nothing uploads); a reply is cut into sentences (`splitSentences`) and the next one is made while the first plays.
  `createVad()` ends a take after a pause ("Stop when I stop talking": off for a new install since 0.4.4, so a
  take ends when you press again; an install set up before keeps it as it had it) and, with "Listen for my voice", starts one
  when you talk (with the half second before it). **Minimum mic level to start listening** (Settings → Voice & speech,
  kept per browser in `localStorage` `kriya-one.micMinDb`, `web/miclevel.js`): when set, hands-free starts a take only
  when the VAD says speech AND the frame's level (dBFS of its RMS) is at or above the threshold for 200 ms
  (`VadGate` `minDb`), so low background noise doesn't start one. Off by default (the behaviour before); a change
  applies at once, in other tabs too. The settings show a live meter with the threshold line, and **Calibrate**
  (3 s of room noise → its 95th percentile + 8 dB).
- **Low-latency spoken replies**: the first chunk of a reply is its first clause, not its whole first sentence
  (`speechChunks` / `firstClause`: after a comma, semicolon, colon or dash, or before "and", "but", "so", "because",
  "which", between 16 and 70 characters, else the first one up to 112), so synthesis starts on a few words; the next
  chunk is made while it plays and the `<audio>` parts follow each other with no gap. The speech server's parts
  (`server/voice.ts ttsParts`) start the same way. And the server sends a reply's SAY line on the event stream
  (`say.early`) the moment the transcript has it, before the turn ends (the Stop hook, the transcript's catch-up and
  the chat post are about a second more): the tab that would read the reply (the same `speakrule.js` rule) starts
  speaking it at once, and doesn't read it again when the chat message comes. Stop and barge-in cancel the parts still
  to come as before. Measured in headless Chromium (Kitten nano on WASM, warm): the first audio of a 92-character SAY
  line 1105 → 761 ms after the reply reached the page, of a 200-character reply 1458 → 603 ms.
- **Audio files**: [audio-files.md](audio-files.md) (`render_audio`, the same models, chunked, resumable).
- `web/voiceworker.js` (a module Web Worker): Transformers.js 4.3.2 (Moonshine, Whisper with a decoder prompt, Silero),
  Parakeet Ultra and Fluid Speech Mini on its ONNX Runtime directly (above),
  and one adapter per speech model (Supertonic's own web helper, Kitten on ONNX Runtime's plain WASM build, Kokoro via
  kokoro-js, loaded only when chosen). The VAD runs in a second worker so a long transcription never delays it.
  ZONOS3-Mini runs Zyphra's built web engine from the page (it spawns its own two workers).
- The transcript goes through the server's vocabulary pass (`POST /api/voice/fix`, `server/vocabfix.ts`), like every
  transcript the servers make.
- Speech models without a text normalizer get `speakable(text)`: numbers, times, money and percentages in words.

## Ready before you need it (web/voicestatus.js)

- **Setup**: after the Voice step's "Save and continue" (voice in this browser), "Getting your voice ready" downloads
  and warms up speech-to-text, the VAD and the speech model with a progress bar ("Downloading voice model… 40/98 MB",
  "Setting up…", "Ready") and goes on to the last step. Skip goes on at once; the models keep loading in the page,
  and the chat picks up from Cache Storage what had arrived.
- **The chat**: every time the app opens, `warmVoice()` loads the models (each with one warm-up run: a second of
  silence through speech-to-text, "Ready." through the speech model) and the chip in the app bar says
  "Voice loading… speech recognition ✓ · voice 60%", then "Voice ready" for a moment. The weights are in Cache Storage
  (`kriya-voice-models`), so a re-open only initialises them. Moving between the app's views keeps the same worker;
  Kriya One's settings are a page of their own, so coming back from them is a re-open (from the cache).
- **A press while speech recognition is loading** records at once, says "speech recognition still loading (60%):
  it's written down once ready", and when sent shows "Waiting for speech recognition… 80%" until it can transcribe.
  The Talk button's tooltip says why it isn't ready, with a progress line under it.
- **The API**, for any control: `onVoiceStatus(f)` (or the window event `kriya:voice-status`), `voiceStatusNow()`,
  `warmVoice()`, `asrReady()`, and `micState(status, voice)` → `{state: 'loading'|'ready'|'listening'|'transcribing',
  progress, why}` (a composer mic: `setMicState(m.state, m.progress)`). The mic is "ready" once speech recognition is,
  even while the speech model still loads.

## The fallback for voice servers (0.4.7)

On **Voice servers**, the same models stand in for a server that is down (Settings → Voice: "When a voice server is
down, use this browser's voice", on by default): that half of a take or a reply runs here, the voice overlay says
"Using this browser's voice: <server> is down" once, the title-bar chip while it lasts, and the servers are used again
at the next status that says they answer. The models are the ones chosen under **In this browser** (or its defaults);
they download the first time they are needed, from Kriya One's mirror. See
[SERVICES.md → The browser fallback](SERVICES.md#the-browser-fallback-047-u11).

## Libraries and weights

- **Code** is Kriya One's own copy, served from the container (`web/vendor/voice/`, `web/vendor/zonos3/`); no CDN.
  `node scripts/build-voice-vendor.mjs` rebuilds `voicelibs.js`, `kokorolibs.js` and the ONNX Runtime WASM files at
  pinned versions and writes `VERSIONS.json` (sha256 of each file, checked by `test/browservoice.test.ts`).
- **Weights** are never in the image. Each repo is pinned to a commit (`REVISIONS` in `server/voicemodels.ts`). The
  worker asks this server's mirror first (`/voice-models/<repo>/resolve/<rev>/<file>`): on a miss the server downloads
  the file from Hugging Face into its data volume (`$UPA_HOME/.one/voice-models`, i.e. `~/Kriya/<name>/data`), checks
  size and SHA-256 against the repo listing, and serves it. A model chosen in Settings (or the one the chosen language needs) is downloaded here first; until it is
  whole, browsers keep getting the model used before (`server/modelswap.ts`, `voiceswap.ts`). When the
  mirror can't serve a file the browser loads it from Hugging Face directly. Either way the browser keeps it in Cache
  Storage (`kriya-voice-models`; ZONOS3's engine uses its own, `zonos3-web-models-v5`), so the second load is local.
  `UPA_VOICE_MIRROR=0` turns the mirror off; `UPA_VOICE_MODEL_UPSTREAM` points it at another Hugging Face mirror.
- **eSpeak NG is not shipped** (0.4.8-rc.3). Kokoro turns English text into phonemes with eSpeak NG, which is
  GPL-3.0-or-later, so it is not in Kriya One's Apache-2.0 code or image: `kokorolibs.js` has kokoro-js with a small
  stub in place of its `phonemizer` package (`scripts/build-voice-vendor.mjs`; the build fails if eSpeak NG code is
  in the file, and `test/voiceruntime.test.ts` checks every file under `web/`). When Kokoro first speaks (or is chosen
  in Settings → Voice), the stub imports `/voice-runtime/phonemizer-1.2.1/phonemizer.js`; the server
  (`server/voiceruntime.ts`) downloads the `phonemizer` npm package (eSpeak NG compiled to WASM) once from the npm
  registry, pinned and checked against its sha512, into `$UPA_HOME/.one/voice-runtime/phonemizer-1.2.1/`, with
  eSpeak NG's licence (`COPYING`, GPL-3.0, from the eSpeak NG repository at tag 1.52.0, checked), the wrapper's
  `LICENSE` (Apache-2.0) and `SOURCE.txt` (where the source code is) beside it; each is served at the same path. The
  other voices (Supertonic, Kitten, ZONOS3) and speech-to-text don't use it. Offline before that first download,
  Kokoro says it couldn't load eSpeak NG ("Kokoro needs eSpeak NG, which this server downloads on first use…"):
  choose another voice, or connect once.

## The vocabulary

One list for everything: Kriya One settings → **Vocabulary** (also on the /setup Voice step), kept by
`server/onework.ts` in `/agent/.one/vocab.json` (the server's own file, 0600). The same list is what `vocab_suggest`
adds to after the user approves, what `GET /api/vocab` answers, the speech keywords (`/api/voice/status`), the Whisper
decoder prompt (`<|startofprev|>`) and the correction every transcript gets (`vocab.ts` → `vocabfix.ts`: explicit
variants; multi-word near misses; and the phonetic pass: the same letters split or cased differently, or the same
sound key with letters at most 2 apart, never a common English word). `PUT` (and the older `POST`)
`/api/one/vocab {terms}` replaces it. It starts empty. Words that a 04d1dbe install kept in `one.json` ("Words to
recognise") move into it once at start, unless the list was already saved.

## Limits

- Moonshine, Parakeet Ultra, Fluid Speech Mini, Kitten and Kokoro (as shipped) are English only (Parakeet Ultra
  knows 25 European languages too; Kriya sends it English speech). Whisper large-v3-turbo hears Hindi, Kannada, Tamil,
  Telugu, Malayalam, Marathi, Bengali and Gujarati (choose the language in Settings), less accurately than English;
  Kannada is among Whisper's weaker languages. Supertonic 3 speaks Hindi but Kriya sends it English today; ZONOS3 has
  Hindi voices. No model here speaks Kannada.
- The microphone needs a secure context: `http://localhost` is one; another device on the LAN needs HTTPS.
- ONNX Runtime runs one WASM thread (the panel isn't cross-origin isolated); WebGPU is what makes it fast.
