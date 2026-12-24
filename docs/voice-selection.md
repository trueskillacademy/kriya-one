# Which voice models run on this computer (NAT-VOX2, 0.5.1)

Kriya One's native voice runs a listening model (speech to text, ASR) and a speaking model (text to speech, TTS) on
the user's computer. When the user leaves a model on **Automatic** (the default for both since 0.5.1), Kriya picks
it for the hardware. This page explains how. The code is `server/voicehw.ts` (the probe), `server/voicebench.ts` and
`server/voicedaemon/bench.ts` (the test) and `server/voiceselect.ts` (the rule). Settings → Voice → **How voice runs
here** shows the inputs, the result and the reason in one line.

The founder's requirement (12 Dec 2026): *benchmark the GPU if there is one; if not, have a rule based on RAM and GPU
yes/no; if it is CPU only, how powerful is the CPU; then come up with metrics for choosing the most appropriate model.*

## 1. What Kriya looks at (the probe)

Cheap OS queries, each with a time limit. No drivers are installed and nothing needs admin rights.

| | Linux | macOS | Windows |
|---|---|---|---|
| RAM, total and free | `/proc/meminfo` (MemAvailable) | `sysctl hw.memsize` (free: unknown, see below) | CIM `Win32_OperatingSystem` |
| CPU model, cores, threads | `lscpu` (else `/proc/cpuinfo`) | `sysctl machdep.cpu.brand_string hw.physicalcpu hw.logicalcpu` | CIM `Win32_Processor` |
| Vector instructions | `lscpu` flags: AVX2, AVX-512, NEON, SVE… | `sysctl hw.optional.*` | `IsProcessorFeaturePresent` (AVX, AVX2, AVX-512) |
| GPUs | `lspci -mm`, `nvidia-smi` | `system_profiler SPDisplaysDataType` | CIM `Win32_VideoController`, `nvidia-smi` |
| GPU paths for the voice engine | CUDA only on x64 with the engine's CUDA provider library | CoreML | DirectML (any real GPU) |

Windows uses one PowerShell call. macOS has no useful "free memory" figure, because it keeps memory in caches it gives
back, so the rule uses a share of the total there. A GPU only counts when the voice engine (onnxruntime-node 1.31.1)
has a path to it:

- gb10-desktop's NVIDIA GB10 has no path, because there is no CUDA build for linux/arm64. Settings says so.
- Intel Macs run onnxruntime-node 1.19.2 instead, on the CPU. It is the newest release whose darwin/x64 build loads on
  macOS 12 (the later darwin/x64 builds need macOS 13.3 or newer, and there are none after 1.23.2).
- An integrated GPU (Intel HD, UHD or Iris Xe, or an AMD APU) gets no credit. It shares the CPU's memory and is often
  slower than the CPU for these models.

WebGPU in the Electron window is shown as well, from the existing browser GPU check. It matters for voice in the
browser, not for the native engine.

## 2. The test (the micro-benchmark)

- **Workload.** A fixed ONNX graph is built in memory, so there is nothing to download or ship
  (`server/voicedaemon/benchmodel.ts`). It has six feed-forward blocks (MatMul → ReLU → MatMul → residual) over
  100 frames × 256 features, about one second of a speech encoder. Each run is 0.63 GFLOP, and the weights are
  12.6 MB, generated from a fixed seed. Every computer runs the same bytes.
- **Measures.** The test reports these numbers:
  - `refRtf1`: seconds per run on **one thread**, which is how fast one core is. The models depend mostly on this.
  - `refRtf`: seconds per run at the voice daemon's thread count (2 / 4 / 6 by RAM, as `detectProfile` sets it).
  - The same for each GPU execution provider that is there (DirectML, CoreML, CUDA).
  - Peak memory.
- **Limits.**
  - Measuring stops after 6 s, and each measurement after 1.5 s (at least 5 runs).
  - The child process is killed at 10 s.
  - The test stops if it adds more than 200 MB. It added 80–86 MB on gb10-desktop.
  - It does not start with less than 0.5 GB free.
- **Where it runs.** It runs in its own process (`node server/voicedaemon/bench.ts`), never in the server or the voice
  daemon, so a crashing GPU provider costs nothing.
- **When it runs.** Once during voice setup, after the engine is installed and before any model is downloaded, so
  'auto' downloads the measured choice. It also runs once in the background for an installation that has the engine
  but has never been tested. And it runs when the user clicks **Re-test this computer**.
- **Never while voice is in use.** A turn or the setup holds the voice host (VOX1's lease). If the user asks during
  one, the answer is "voice is in use: try again when it is quiet". `KRIYA_VOICE_BENCH=0` turns the test off.
- **Storage.** The result is kept in `<home>/.one/voice-bench.json` together with the machine it ran on. A result
  from other hardware (more RAM, another GPU) is ignored.

## 3. The catalogue (what each model costs)

The figures below were measured on gb10-desktop, pinned to the GB10's Cortex-X925 cores, with onnxruntime-node 1.31.1
on the CPU. Each figure is the median of 3 runs after a warm-up, over a 10.35 s English take. The raw runs are in the
NAT-VOX2 job folder: `calibrate/calibration-x925.jsonl`, `calibrate.mts`, `analyze.mjs`.

- **Download:** the files the daemon fetches, from the Hugging Face listing at the pinned revision (`REVISIONS`).
- **Memory:** the daemon's RSS growth with the model loaded and running.
- **Cost:** the model's real-time factor (RTF) divided by the test's, both on one thread.

| Model | Kind | Quality (higher is better) | Download | Memory | RTF 1 / 2 / 4 threads (X925) | Cost | Speed-up 2 / 4 threads | GPU path in its driver | Automatic? |
|---|---|---|---|---|---|---|---|---|---|
| Moonshine tiny | ASR | 0 | 32 MB | 150 MB | 0.024 / 0.020 / 0.019 | 4.5 | 1.21 / 1.26 | DirectML | yes (English) |
| Moonshine base | ASR | 1 | 67 MB | 240 MB | 0.044 / 0.034 / 0.029 | 8.4 | 1.28 / 1.52 | DirectML | yes (English) |
| Parakeet 110M | ASR | 2 | 101 MB | 225 MB | 0.021 / 0.016 / 0.013 | 3.9 | 1.33 / 1.60 | DirectML | yes (English) |
| Fluid Speech Mini | ASR | 3 | 300 MB | 425 MB | 0.197 / 0.106 / 0.063 | 37.0 | 1.86 / 3.14 | DirectML | yes (English) |
| Whisper base | ASR | 1 | 80 MB | 485 MB | 0.102 / 0.070 / 0.052 | 19.1 | 1.46 / 1.97 | DirectML | other languages |
| Whisper large-v3-turbo | ASR | 2 | 762 MB | 2480 MB | 2.26 / 1.13 / 0.62 | 433 | 1.99 / 3.66 | DirectML | other languages |
| Parakeet Ultra | ASR | 4 | 497 MB | 665 MB | 0.067 / 0.040 / 0.028 | 12.8 | 1.69 / 2.39 | DirectML | no (opt-in) |
| Kitten TTS nano | TTS | 0 | 23 MB | 310 MB | 0.090 / 0.055 / 0.034 | 16.6 | 1.64 / 2.66 | none (always CPU) | yes |
| Supertonic 3 | TTS | 2 | 400 MB | 525 MB | 0.343 / 0.171 / 0.148 | 64.0 | 2.01 / 2.32 | CoreML, DirectML | yes |

Notes on the table:

- The quality order is the one Settings already uses (`ASR_RANK` in `web/browservoicelib.js`). On 500 real
  Indian-English clips, Parakeet 110M scored 14.4 % WER and Moonshine base 17.5 %. Fluid Speech Mini is the standard
  on a Mac.
- Kokoro, ZONOS3 and Rumble-2-Flash stay opt-in and are not in 'auto'. Kokoro needs the GPL eSpeak runtime, and the
  other two are WebGPU or heavy.
- The voice daemon itself (Node, ONNX Runtime, transformers.js) takes about 260 MB before any model.

**Prediction.** For a model on this computer:

    predicted RTF = cost × refRtf1(this computer) / speed-up(daemon threads, capped at 4)

If a GPU provider ran the test faster than the CPU did at the same threads, and the model's driver uses that provider,
the prediction is divided by that ratio, at most 4×. This is the GPU credit. It is not calibrated per GPU, so it is
capped.

**Check on other cores.** The same models were run on the GB10's slower Cortex-A725 cores, which are 2.8× slower per
core (reference 0.0150 s against 0.0053 s). The predictions made from the X925 numbers were **1–61 % slower than
measured (median 27 %) and never faster**, over 24 runs (8 models × 1, 2 and 4 threads):

| Model | Measured A725 (1 / 2 / 4 threads) | Predicted | Error |
|---|---|---|---|
| Supertonic 3 | 0.932 / 0.468 / 0.409 | 0.958 / 0.476 / 0.413 | +3 / +2 / +1 % |
| Kitten nano | 0.228 / 0.130 / 0.086 | 0.248 / 0.151 / 0.093 | +9 / +16 / +8 % |
| Fluid Speech Mini | 0.501 / 0.271 / 0.149 | 0.555 / 0.298 / 0.177 | +11 / +10 / +19 % |
| Parakeet 110M | 0.048 / 0.034 / 0.027 | 0.058 / 0.044 / 0.037 | +23 / +28 / +34 % |
| Moonshine base | 0.088 / 0.063 / 0.052 | 0.126 / 0.098 / 0.083 | +43 / +56 / +61 % |

The largest errors are on the light models, far below their limits, so they never change a choice. Near the limits
(Supertonic 3, Fluid Speech Mini) the error is 1–19 %, always on the safe side.

## 4. The rule

Every step is deterministic: the same hardware and test result always give the same answer.

1. **Under 6 GB of RAM: Moonshine tiny + Kitten TTS nano, always.** This is the 0.5.0 rule ("low-memory PCs get the
   smallest TTS and ASR"). It is also the `low` row of `detectProfile`, which the voice daemon enforces as well: it
   ignores a measured choice on the low profile. A test never raises it.
2. **With a test result**, for each kind, highest quality first, the model is picked when all of these hold:
   - it is in 'auto' for the language: English models for English, Whisper models for other languages;
   - its predicted RTF is under the limit: **ASR under 0.3** (dictation keeps up with a long take) and **TTS under
     0.5** (a reply starts quickly and never stutters);
   - its memory × 1.25 fits what voice may use, after the daemon and the ASR already picked (on a computer under
     4.5 GB, the daemon holds one model at a time).

   What voice may use is free RAM minus 1 GB for everything else, and never more than 40 % of the RAM (25 % of the
   RAM on macOS). If no model of a kind passes, the smallest is used (Moonshine tiny or Whisper base, Kitten nano).
3. **No test yet** (or the test failed), the conservative table below is used. The test can only move a computer up
   from it.

| RAM | Usable GPU (a GPU provider, not integrated) | CPU | Listening | Speaking |
|---|---|---|---|---|
| < 6 GB | any | any | Moonshine tiny | Kitten TTS nano |
| ≥ 6 GB | any | slow: < 4 threads, or x86 without AVX2 | Moonshine tiny | Kitten TTS nano |
| ≥ 6 GB | no | not slow | Parakeet 110M | Kitten TTS nano |
| 6–14 GB | yes | not slow | Parakeet 110M (Mac: Fluid Speech Mini) | Supertonic 3 |
| ≥ 14 GB | yes | not slow | Parakeet 110M (Mac: Fluid Speech Mini) | Supertonic 3 |

For another language, listening is Whisper base, or Whisper large-v3-turbo with a usable GPU and 14 GB or more.

**Why these thresholds:**

- *6 GB.* This is the 0.5.0 rule and `detectProfile`'s `low` row. oldwindows (3.5 GB, about 1 GB free) is where it
  came from.
- *RTF 0.3 and 0.5.* These are the founder's brief. A 10-second take is written down in under 3 s, and a 10-second
  answer is spoken from about the first sentence. The prediction errs on the slow side (section 3), so a model just
  under the limit is really a little faster than predicted.
- *×1.25 memory and 1 GB headroom.* Allocator growth and longer takes than the 10 s calibration. The 1 GB keeps the
  browser, the shell and the user's other applications fitting.
- *No credit for an integrated GPU.* It shares the CPU's memory bandwidth, and the browser's GPU check already rates
  older Intel graphics "weak".
- *Supertonic 3 needs a GPU in the table.* On a CPU it needs a core like gb10-desktop's X925 (predicted RTF 0.15 at
  4 threads). On a 2.8× slower core it is 0.41 measured, close to the limit, and a typical laptop core is in between.
  Without a test, Kitten is the safe choice. The test moves a fast-CPU laptop up.

### A new model is used when it is ready (NAT-MODELSAVE1)

Saving a voice setting works out the model it needs now (`auto` depends on the language). A model that isn't on this
computer yet downloads in the background; the page shows the MB, "Ready", or what went wrong with **Try again**. The
model used before keeps answering until then. The change is kept in `.one/model-changes.json`, so a restart goes on
with the download. The same mechanism (`server/modelswap.ts`) serves voice in the browser and the models of services
(there Kriya asks the server whether it has the model; it downloads nothing).

## 5. The five reference machines (unit tests: `test/voiceselect.test.ts`)

| Machine | Table (no test) | With the test |
|---|---|---|
| oldwindows: Windows 10, 3.5 GB, Intel HD, Celeron J1900 (4 threads, no AVX) | Moonshine tiny + Kitten (low memory) | the same, always |
| Founder's Mac: M4, 16 GB | Fluid Speech Mini + Supertonic 3 | Fluid Speech Mini + Supertonic 3 (Supertonic on CoreML when it is faster) |
| gb10-desktop: GB10, 121.7 GB, no usable GPU | Parakeet 110M + Kitten | **Fluid Speech Mini (RTF 0.06) + Supertonic 3 (0.15)**, measured |
| A typical 8 GB Windows laptop, Iris Xe | Parakeet 110M + Kitten | a fast i5: Fluid Speech Mini + Supertonic 3; a slow one: Parakeet 110M + Kitten |
| A 32 GB desktop with an RTX 3060 | Parakeet 110M + Supertonic 3 (DirectML) | Fluid Speech Mini + Supertonic 3, both with DirectML credit |

The "why" line in Settings for each machine looks like this:

- oldwindows: *"3.5 GB RAM, no usable GPU (Intel(R) HD Graphics, integrated), slow CPU (4 threads, no AVX2) → Moonshine
  tiny + Kitten TTS nano"*
- gb10-desktop: *"122 GB RAM, no usable GPU (NVIDIA GB10), CPU RTF 0.005 on the test → Fluid Speech Mini + Supertonic 3"*

## 6. Limits of this version

- **GPU providers are not calibrated per GPU.** They get credit from the same synthetic test, capped at 4×.
  Calibrating DirectML and CoreML on real machines (the founder's Mac, a Windows PC with a GPU) is the next step.
- **audio.cpp (Metal/Vulkan) is not tested.** On a Mac 'auto' still sends Supertonic 3 to audio.cpp. The selector
  picks the models, not the engine (`resolveAutoBackend`).
- **The costs come from one CPU family (Arm).** On x86, the speed-up from AVX2 or AVX-512 kernels can differ. The test
  measures the reference workload on that CPU, but the cost ratio per model is assumed to carry over. The check on
  the A725 cores (a different Arm core) held within 61 %, always on the slow side.
