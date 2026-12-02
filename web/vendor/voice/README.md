# web/vendor/voice: the in-browser voice engine's libraries

Served by Kriya One itself (no CDN for code). See docs/kriya-one/browser-voice.md.

| file | what | licence | from |
|---|---|---|---|
| `voicelibs.js` | Transformers.js 4.3.2 (+ ONNX Runtime Web 1.31.0-dev it bundles), as one ES module | Apache-2.0 / MIT | `scripts/build-voice-vendor.mjs` |
| `kokorolibs.js` | kokoro-js 1.2.1 with a stub in place of its `phonemizer` package: eSpeak NG (**GPL-3.0**) is **not** in it; the stub loads it at run time from `/voice-runtime/` (the server downloads it from npm on first use: `server/voiceruntime.ts`); loaded only when Kokoro is chosen | Apache-2.0 | same (`--only kokoro`) |
| `ort-wasm-simd-threaded.asyncify.{mjs,wasm}` | ONNX Runtime Web's WebGPU + WASM runtime (Transformers.js, Supertonic) | MIT | same |
| `ort-wasm/` | ONNX Runtime Web 1.31.1, plain WASM build (Kitten TTS) | MIT | same |
| `ort-jspi/` | ONNX Runtime Web 1.31.1, JSPI build (its native WebGPU EP; runs 8-bit `MatMulNBits`): Rumble-2-Flash only, imported when that model loads; needs JSPI (Chrome/Edge 137+) | MIT | same |
| `supertonic-helper.js` | Supertone's web helper for Supertonic 3 (github.com/supertone-inc/supertonic `web/helper.js`), its ONNX Runtime import changed to `voicelibs.js` | MIT | copied |
| `kitten.js` | Kitten TTS 2 for ONNX Runtime Web: voices (.npz), English G2P, tokens, synthesis (written for Kriya) | Apache-2.0 (as Kriya) | this repo |
| `kitten-g2p-en.tsv` | English word → IPA (254k words): misaki `us_gold` + `us_silver` (hexgrad/misaki) and KittenML's `cmu_misaki_us.json` (CMUdict), merged | Apache-2.0 (misaki), BSD-2 (CMUdict) | merged once |
| `VERSIONS.json`, `LICENSES.txt` | versions and sha256 of the built files; the packages' licences | | the build script |

`web/vendor/zonos3/`: Zyphra's ZONOS3-Mini web engine (`servers/web`, built with `pnpm build` at commit 6ff97ca:
`engine.js`, `worker.js`, `codec-worker.js`), MIT, its LICENSE beside it.

Model weights are not here: they load from Hugging Face at pinned revisions, through Kriya One's mirror
(`server/voicemodels.ts`).
