# Model licences

No model weights are stored in this repository or shipped in the Kriya One app or installers. The in-browser voice models are
downloaded **at run time**, the first time the user picks them, from Hugging Face at pinned revisions
(`REVISIONS` in `server/voicemodels.ts`), through Kriya One's own mirror (`server/voicemodels.ts`, kept in the
assistant's data folder). Each model keeps its own licence; the panel shows it next to the model (Settings → Voice).
Engines' models (Claude, GPT, Gemini, a local model) run under the user's own account or server and are not
distributed by Kriya One at all.

| Model (Hugging Face repository) | Used for | Licence (as published by its authors) |
|---|---|---|
| `onnx-community/moonshine-base-ONNX`, `onnx-community/moonshine-tiny-ONNX` | speech to text | MIT |
| `onnx-community/whisper-base` | speech to text | Apache-2.0 (Whisper: MIT) |
| `onnx-community/whisper-large-v3-turbo` | speech to text | MIT (Whisper) |
| `mewse/parakeet-tdt_ctc-110m-onnx-int4` | speech to text | **CC BY 4.0** (NVIDIA Parakeet TDT-CTC 110M; ONNX int4 build by mewse): attribution required |
| `ryusei-46/parakeet-ultra-ONNX-WebGPU` | speech to text | **CC BY 4.0** (Moondream Parakeet Ultra, from NVIDIA Parakeet TDT 0.6B v3): attribution required |
| `mosiah/fluid-speech-mini-onnx-webgpu` (or `FluidVoice-Labs/fluid-speech-mini-onnx`) | speech to text | **CC BY 4.0** (Fluid Speech Mini by FluidVoice, built on NVIDIA Parakeet TDT 0.6B v3 and Moondream Parakeet Ultra): attribution required |
| `trueskillacademy/rumble-2-flash-web` (the browser's name for it: `kriya-local/rumble-2-flash-web`, `UPSTREAM_REPOS` in `server/voicemodels.ts`; a server's own model folder, `LOCAL_SOURCES`, comes first) | speech to text (opt-in) | Apache-2.0 (Reson8 Rumble-2-Flash, from Qwen3-ASR-0.6B; converted to ONNX and quantised by Kriya: the repo carries the LICENSE, a NOTICE and a README saying so) |
| `KittenML/kitten-tts-2-nano` | text to speech | Apache-2.0 |
| `Supertone/supertonic-3` | text to speech | **OpenRAIL-M**, with use restrictions (say that it is AI speech; no impersonation) |
| `Zyphra/ZONOS3-Mini` | text to speech | Apache-2.0 (weights), MIT (web engine) |
| `onnx-community/Kokoro-82M-v1.0-ONNX` | text to speech | Apache-2.0 (its pronunciation, eSpeak NG, is GPL-3.0: not bundled; downloaded by the server on first use, `server/voiceruntime.ts`) |
| Paradee Heart v3 (bundled in `web/vendor/paradee/v3/models/v3.pdn`) and nine optional Paradee voices (Wren, Everly, Hadley, Bryony, Maeve, Miles, Trevor, Edwin, Hugh — downloaded on demand from Kriya One's own GitHub release, SHA-256 pinned in `server/voicemodels.ts`) | text to speech | Apache-2.0 (Paradee-8M v1.1 by Sahil Mahendrakar, Kokoro-82M by hexgrad, Phonon-31m-en and `gradium/phonon-voices` by Gradium, misaki 0.9.4; **no eSpeak NG**) |
| `onnx-community/silero-vad` | voice activity detection | MIT |

The list is taken from `web/browservoicelib.js` (each model's `licence` field) and must be kept in step with it. The
CC BY 4.0 attributions are shown in the panel where the model is chosen. Check each model card on Hugging Face for
the authoritative terms before relying on this table.
