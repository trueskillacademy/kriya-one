# Paradee web TTS bundle licences (retrieved 2026-12-24)

All files bundled in `web/vendor/paradee/` are licensed under the **Apache License 2.0**
(https://www.apache.org/licenses/LICENSE-2.0).

**No eSpeak NG is included.** The bundled `v3/frontend/us.plx2` + `v3/frontend/plx2_nn.wasm`
provide a compact lossless US-English lexicon and built-in out-of-vocabulary G2P with no
GPL-3.0 eSpeak NG dependency.

## Bundled components and credits

| Path | Component & Origin | Licence |
|---|---|---|
| `v3/engine/pdn.mjs`, `v3/engine/pdn.wasm`, `v3/engine/pdn_r.wasm`, `v3/paradee.mjs`, `v3/frontend/plx2.mjs`, `v3/frontend/plx2_nn.wasm`, `v3/frontend/espeak_chain.mjs`, `v3/frontend/tokenizer.mjs` | pdn v3 WebAssembly TTS engine and PLX2 runtime (mesmer.tools `/paradee/v3/`) | Apache-2.0 |
| `v3/models/v3.pdn` | Heart v3 weights (Paradee-8M v1.1 by Sahil Mahendrakar; Kokoro-82M `af_heart` by hexgrad) | Apache-2.0 |
| `v3/frontend/us.plx2` | Compact lossless encoding of misaki 0.9.4 (github.com/hexgrad/misaki) `us_gold.json` + `us_silver.json` with built-in OOV G2P | Apache-2.0 |
| `v3/frontend/misaki_lite.mjs`, `v3/frontend/misaki.js`, `v3/frontend/tokenizer.json` | JavaScript port of misaki's `en.py` G2P logic and release tokenizer | Apache-2.0 |
| `pv/engine/pdn.mjs`, `pv/engine/pdn.wasm`, `pv/engine/pdn_r.wasm` | pdn WebAssembly engine for the nine optional Phonon-student voices (mesmer.tools `/paradee/pv/`) | Apache-2.0 |

## Optional downloadable voices (not bundled; downloaded from Kriya One GitHub release)

The nine optional voices (`default-9a48ecf2.pdn.gz` [Wren], `everly-a3a06359.pdn.gz`,
`hadley-585aea65.pdn.gz`, `bryony-78e91f50.pdn.gz`, `maeve-ae22f81f.pdn.gz`,
`miles-6a7d64b9.pdn.gz`, `trevor-44423ad1.pdn.gz`, `edwin-504402db.pdn.gz`,
`hugh-4d6e7ec9.pdn.gz`) are small student models trained on Phonon-31m-en
(https://huggingface.co/gradium/phonon-31m-en) and `gradium/phonon-voices`
(revision `0ee17205`, https://huggingface.co/gradium/phonon-voices) by Gradium
(built on Kyutai's Pocket TTS and the Mimi codec). Wren's sound model was warm-started
from Paradee v2's Heart decoder (Kokoro-82M `af_heart`, Apache-2.0). All nine student
models are released under **Apache-2.0**.

The voices are synthetic. Do not use them to impersonate a real person or to mislead
listeners about who is speaking.
