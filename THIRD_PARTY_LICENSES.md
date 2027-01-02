# Third-party licences

Kriya One's own code is under the Apache License 2.0 ([LICENSE](LICENSE)). This file lists the third-party components
it uses: the npm packages installed with it, the files bundled in this repository, the Go module kriya-host uses, and
what the installers and Kriya One download on this computer (not stored in this repository). The models it downloads
at run time are in [docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md).

Regenerate the npm table after a dependency change: `npm ls --omit=dev --all --parseable` and each package's
`license` field (the method used for this file), or `npx license-checker --production --summary`.

## npm packages (runtime dependencies and everything they pull in)

| Package | Version | Licence |
|---|---|---|
| `accepts` | 2.0.0 | MIT |
| `ajv` | 8.20.0 | MIT |
| `ajv-formats` | 3.0.1 | MIT |
| `body-parser` | 2.4.0 | MIT |
| `bytes` | 3.1.2 | MIT |
| `call-bind-apply-helpers` | 1.0.2 | MIT |
| `call-bound` | 1.0.4 | MIT |
| `chrome-devtools-mcp` | 1.15.0 | Apache-2.0 (bundles its own dependencies: see below) |
| `content-disposition` | 2.0.1 | MIT |
| `content-type` | 1.0.5 | MIT |
| `content-type` | 2.1.0 | MIT |
| `cookie` | 0.7.2 | MIT |
| `cookie-signature` | 1.2.2 | MIT |
| `cors` | 2.8.6 | MIT |
| `cross-spawn` | 7.1.2 | MIT |
| `debug` | 4.4.3 | MIT |
| `depd` | 2.0.0 | MIT |
| `dunder-proto` | 1.0.1 | MIT |
| `ee-first` | 1.1.1 | MIT |
| `encodeurl` | 2.0.0 | MIT |
| `escape-html` | 1.0.3 | MIT |
| `es-define-property` | 1.0.1 | MIT |
| `es-errors` | 1.3.0 | MIT |
| `es-object-atoms` | 1.1.2 | MIT |
| `etag` | 1.8.1 | MIT |
| `eventsource` | 3.0.7 | MIT |
| `eventsource-parser` | 3.1.1 | MIT |
| `express` | 5.3.0 | MIT |
| `express-rate-limit` | 8.7.1 | MIT |
| `fast-deep-equal` | 3.1.3 | MIT |
| `fast-uri` | 3.1.9 | BSD-3-Clause |
| `finalhandler` | 2.1.1 | MIT |
| `forwarded` | 0.2.0 | MIT |
| `fresh` | 2.0.0 | MIT |
| `function-bind` | 1.1.2 | MIT |
| `get-intrinsic` | 1.3.0 | MIT |
| `get-proto` | 1.0.1 | MIT |
| `gopd` | 1.2.0 | MIT |
| `hasown` | 2.0.4 | MIT |
| `has-symbols` | 1.1.0 | MIT |
| `hono` | 4.13.23 | MIT |
| `@hono/node-server` | 2.1.11 | MIT |
| `http-errors` | 2.0.1 | MIT |
| `iconv-lite` | 0.7.3 | MIT |
| `inherits` | 2.0.4 | ISC |
| `ip-address` | 10.7.4 | MIT |
| `ipaddr.js` | 1.9.1 | MIT |
| `isexe` | 2.0.0 | ISC |
| `is-promise` | 4.0.0 | MIT |
| `jose` | 6.2.12 | MIT |
| `json-schema-traverse` | 1.0.0 | MIT |
| `json-schema-typed` | 8.0.2 | BSD-2-Clause |
| `marked` | 18.1.1 | MIT |
| `math-intrinsics` | 1.1.0 | MIT |
| `media-typer` | 1.1.1 | MIT |
| `merge-descriptors` | 2.0.0 | MIT |
| `mime-db` | 1.54.0 | MIT |
| `mime-types` | 3.0.2 | MIT |
| `@modelcontextprotocol/sdk` | 1.32.1 | MIT |
| `ms` | 2.1.3 | MIT |
| `negotiator` | 1.1.0 | MIT |
| `object-assign` | 4.1.1 | MIT |
| `object-inspect` | 1.13.4 | MIT |
| `once` | 1.4.0 | ISC |
| `on-finished` | 2.4.1 | MIT |
| `parseurl` | 1.3.3 | MIT |
| `path-key` | 3.1.1 | MIT |
| `path-to-regexp` | 8.4.2 | MIT |
| `pkce-challenge` | 5.0.1 | MIT |
| `playwright-core` | 1.64.1 | Apache-2.0 |
| `proxy-addr` | 2.0.8 | MIT |
| `qs` | 6.16.1 | BSD-3-Clause |
| `range-parser` | 1.3.0 | MIT |
| `raw-body` | 3.0.2 | MIT |
| `require-from-string` | 2.0.2 | MIT |
| `router` | 2.2.0 | MIT |
| `safer-buffer` | 2.1.2 | MIT |
| `send` | 1.2.1 | MIT |
| `serve-static` | 2.2.1 | MIT |
| `setprototypeof` | 1.2.0 | ISC |
| `shebang-command` | 2.0.0 | MIT |
| `shebang-regex` | 3.0.0 | MIT |
| `side-channel` | 1.1.1 | MIT |
| `side-channel-list` | 1.0.1 | MIT |
| `side-channel-map` | 1.0.1 | MIT |
| `side-channel-weakmap` | 1.0.2 | MIT |
| `statuses` | 2.0.2 | MIT |
| `toidentifier` | 1.0.1 | MIT |
| `type-is` | 2.1.0 | MIT |
| `unpipe` | 1.0.0 | MIT |
| `vary` | 1.1.2 | MIT |
| `which` | 2.0.2 | ISC |
| `wrappy` | 1.0.2 | ISC |
| `zod` | 4.6.7 | MIT |
| `zod-to-json-schema` | 3.25.2 | ISC |

Summary: MIT × 83, ISC × 7, BSD-3-Clause × 2, BSD-2-Clause × 1, Apache-2.0 × 2.

**chrome-devtools-mcp** (Google, https://github.com/ChromeDevTools/chrome-devtools-mcp; the web-devtools tool,
DT1) is one npm package with no dependencies of its own: it ships its dependencies bundled, unmodified, with their
notices in `node_modules/chrome-devtools-mcp/out/Default/gen/src/third_party/THIRD_PARTY_NOTICES` (kept with it) and
its own `LICENSE` (Apache-2.0). Bundled: the MCP SDK, Puppeteer (`puppeteer-core`, `@puppeteer/browsers`),
Chrome DevTools frontend code (`devtools-frontend`, `@paulirish/trace_engine`), Lighthouse and its parts, zod, yargs,
ws and others: Apache-2.0, MIT, ISC, BSD-3-Clause, BSD-2-Clause, 0BSD, and **axe-core 4.14.0 under MPL-2.0**
(file-level copyleft; shipped unmodified inside the Lighthouse bundle; its source: https://github.com/dequelabs/axe-core
at v4.14.0). Installed with the app's `node_modules` (about 11.6 MB); it runs only when the user turns Web DevTools on. Dev-only, not installed by `npm ci --omit=dev`: `typescript` (Apache-2.0), `@types/node` (MIT), `undici-types` (MIT), `fast-check` (MIT), `pure-rand` (MIT). The macOS packager leaves out `typescript` and `@types`; an `.app` built from a checkout with dev dependencies installed also carries `undici-types`, `fast-check` and `pure-rand` (MIT, their licences inside).

## Bundled in this repository

| Path | Component | Licence |
|---|---|---|
| `web/pdfview/pdfjs-4.10.38/` | PDF.js 4.10.38 (Mozilla) | Apache-2.0 (its `LICENSE` beside it) |
| `web/pdfview/pdfjs-4.10.38/cmaps/` | Adobe CMaps (part of the PDF.js distribution) | BSD-3-Clause (`cmaps/LICENSE`) |
| `web/pdfview/pdfjs-4.10.38/standard_fonts/` | Foxit fonts (PDFium) and Liberation Sans (part of the PDF.js distribution) | BSD-3-Clause (`LICENSE_FOXIT`), SIL Open Font License 1.1 (`LICENSE_LIBERATION`) |
| `web/fonts/` | IBM Plex Sans and Mono, Roboto Slab, Chakra Petch, JetBrains Mono (latin subsets, woff2, from Google Fonts), self-hosted for canvas pages | SIL Open Font License 1.1 (`web/fonts/LICENSES.md`) |
| `sdk/examples/live-captions/web/fonts/` | Noto Sans Devanagari (Devanagari subset, woff2, from Google Fonts), self-hosted for the sample app Live Captions | SIL Open Font License 1.1 (`sdk/examples/live-captions/web/fonts/LICENSES.md`) |
| `native-shell/` (the program for native apps, downloaded the first time somebody makes one; not in this repository as a file) | Rust crates (241 on a Mac, 307 on Linux, 235 on Windows), listed with their texts in the notices published beside it (`native-shell/notices.mjs`) | MIT, Apache-2.0, Unicode-3.0, BSD-3-Clause, Zlib, 0BSD, Unlicense and similar; MPL-2.0, unchanged: cssparser, cssparser-macros, dtoa-short, option-ext, selectors. No GPL |
| `server/vendor-winres/` | resedit 3.1.1 and pe-library 2.0.3, Copyright (c) 2018-2026 jet (what is changed: its `README.md`) | MIT (`LICENSE` in each folder) |
| `web/qrcode.mjs` | QR Code Generator for JavaScript, Copyright (c) 2009 Kazuhiko Arase | MIT (notice in the file; text below) |
| `web/icons.js`, `web/help/help.js`, `brands/kriya/kit.js` (inlined icon paths) | Lucide icons (lucide.dev), Copyright (c) Lucide Contributors; parts from Feather, Copyright (c) Cole Bemis | ISC (Lucide), MIT (Feather); texts below |
| `web/icons/*.svg` (`claude.svg`, `anthropic.svg`, `openai.svg`, `googlegemini.svg`) | Simple Icons 16.41.0 (simpleicons.org) | CC0-1.0 (SVG files; underlying vendor marks remain trademarks of Anthropic, OpenAI and Google — see `web/icons/NOTES.md`) |
| `web/vendor/ooxml-sheet/*.js`, `web/vendor/ooxml-sheet/parts/` | ooxml-core and ooxml-ui 3.5.0 (the spreadsheet of xlsx-vanilla-viewer 2.6.0), with two small changes listed in the folder's `README.md`, and the packages they use (exact versions and checksums: `VERSIONS.json`) | Apache-2.0; Lit and jpeg-js BSD-3-Clause; xmldom, fflate, xpath MIT; JSZip used under MIT. All texts and notices: `web/vendor/ooxml-sheet/LICENSES.txt`. The suite's MPL-2.0 part (mtx-decompressor) is **not included**; the build stops if it were |
| `web/vendor/ooxml-sheet/fonts/` | Carlito, Caladea, Tinos, Cousine (Google Fonts, unchanged) | SIL Open Font License 1.1 (`fonts/LICENSES.txt`) |
| `web/vendor/ooxml-office/` | ooxml-core and ooxml-ui 3.5.0, the Word and PowerPoint parts (same packages, versions and checksums as `ooxml-sheet`; built by `scripts/build-office-vendor.mjs`, exact versions and checksums: `VERSIONS.json`), for the apps Document and Presentation | Apache-2.0; Lit and jpeg-js BSD-3-Clause; xmldom, fflate, xpath, opentype.js, ProseMirror, Yjs MIT; pako MIT AND Zlib; DOMPurify used under Apache-2.0; JSZip used under MIT. All texts: `web/vendor/ooxml-office/LICENSES.txt`. **Not included**: mtx-decompressor (MPL-2.0), Microsoft's SmartArt definitions, Office's themes, emf-converter; the build stops if any came in |
| `web/vendor/ooxml-make/` | pptxgenjs 4.0.1 and docx 9.21.0 (with JSZip 3.10.2, pako, fflate 0.8.4, nanoid 6.0.2 and the small packages JSZip uses), bundled for Node by `scripts/build-office-make.mjs`; checksums in `VERSIONS.json` | MIT (pako MIT AND Zlib; inherits ISC; JSZip used under MIT). All texts: `web/vendor/ooxml-make/LICENSES.txt` |
| `web/vendor/voice/voicelibs.js` | Transformers.js 4.3.2 with the ONNX Runtime Web it bundles | Apache-2.0 / MIT |
| `web/vendor/voice/ort-wasm-simd-threaded.asyncify.*`, `web/vendor/voice/ort-wasm/`, `web/vendor/voice/ort-jspi/` | ONNX Runtime Web | MIT |
| `web/vendor/voice/kokorolibs.js` | kokoro-js 1.2.1, with a stub in place of its `phonemizer` package: **eSpeak NG is not included** | Apache-2.0. Loaded only when the Kokoro voice is chosen. |
| `web/vendor/voice/supertonic-helper.js` | Supertone's web helper for Supertonic | MIT |
| `web/vendor/voice/kitten-g2p-en.tsv` | English word → IPA table merged from misaki (`us_gold`, `us_silver`) and CMUdict | Apache-2.0 (misaki), BSD-2-Clause (CMUdict) |
| `web/vendor/voice/LICENSES.txt` | the full licence texts of Transformers.js and kokoro-js, and the notices of the Supertonic helper (MIT, Supertone Inc.) and of CMUdict (BSD-2-Clause, Carnegie Mellon University) for `kitten-g2p-en.tsv` (ONNX Runtime Web's MIT text is under "Full texts" below) | – |
| `web/vendor/zonos3/` | Zyphra ZONOS3-Mini web engine | MIT (its `LICENSE` beside it) |
| `web/vendor/paradee/` | Paradee web TTS runtime (`pdn` v3 + `pv` WebAssembly engines, PLX2 US-English G2P from misaki 0.9.4 with built-in OOV neural G2P, and Heart v3 weights; **eSpeak NG is not included**). Credits: Paradee-8M v1.1 by Sahil Mahendrakar, Kokoro-82M by hexgrad, misaki, mesmer.tools | Apache-2.0 (`web/vendor/paradee/LICENSES.md`, SHA-256 pins in `VERSIONS.json`) |
| `host/assets/u2-0.4.1-loopback.jar` | openatx android-uiautomator-server 0.4.1, patched (`host/u2/`) | MIT (`host/u2/LICENSE`) |
| `host/assets/scrcpy-server-v5.0.1`, `tools/android-device/vendor/scrcpy-server-v5.0.1` | scrcpy server v5.0.1 (Genymobile) | Apache-2.0 |
| `templates/skills/3d-studio/runtime/vendor/occt.js`, `occt.wasm.br` | Open CASCADE Technology 8.0 (`replicad-opencascadejs` 1.2.1; SHA-256 `465b68c209b416396857fad30a6e33e7f5407907373cfe240c194af6d80c4a1d` / `d16f8b4b6a8ee1afab9eccc9101b9f98dfa6417c6b3be8c18cc61d6347523c65`) with Emscripten runtime, musl and LLVM libc++ | **LGPL-2.1-only** with Open CASCADE exception 1.0 (see section below); Emscripten MIT / NCSA, musl MIT, libc++ Apache-2.0 with LLVM exception (`templates/skills/3d-studio/licences/`) |
| `templates/skills/3d-studio/runtime/vendor/replicad.js` (and `.gz`) | replicad 1.2.2, with flatbush 4.10.0 and flatqueue (ISC), opentype.js 2.0.0 (MIT) (SHA-256 `a1308201b16bee42f11d749c90d5d12d127f5fe0bd629e652bf05c99aa73f896` / `e544d58941558da2193038073c98ace09ba7c478ee009d67461b1a4582b5e212`) | MIT (`templates/skills/3d-studio/licences/replicad.txt`, `flatbush.txt`, `opentype.js.txt`) |
| `templates/skills/3d-studio/runtime/vendor/three.js` (and `.gz`) | three.js 0.188.0 (SHA-256 `c3a3cf02f5926766be687c45023d5e17ec2a332ccb8d00e81a4c45f989e7d7f4` / `3057043fb1129fedcf840968ae051156cd43739c27906b4b4e313a45aa08c1d0`) | MIT (`templates/skills/3d-studio/licences/three.txt`) |
| `templates/skills/3d-studio/runtime/vendor/fflate.js` | fflate 0.8.4 (SHA-256 `31936aa6fd573c83a2fcaad9535461eed372e3b1f07aa611445194be0471e4b5`) | MIT (`templates/skills/3d-studio/licences/fflate.txt`) |
| `templates/skills/3d-studio/runtime/vendor/brotli.js` | brotli.js 2.2.0, decoder only (SHA-256 `9e0368fe8997ab0cd1fb09cdfa2b45ae05f06618932a4181d79c82655592fc37`) | MIT, decoder Apache-2.0 (`templates/skills/3d-studio/licences/brotli.txt`, `Apache-2.0.txt`) |
| `templates/skills/3d-studio/runtime/vendor/rapier.js` (and `.gz`), `rapier.wasm.br` | Rapier 3D 0.21.0 with Rust crates parry3d 0.31.1, nalgebra 0.35.0, ena, glam, glamx, hashbrown, js-sys, once_cell, smallvec, web-time (SHA-256 `0c120725a1f9450ca87d9d742501a682a222dbfd08315cda300a5ad466fcdb38` / `891732cdce85d71e841843325be1f1e69d2135d7d54ae0e8e6dd054e47c179fc` / `cf801110fae6a49591dffe3d1a755057fbed5aac88b063ecf5d71ae40c15cda9`) | Apache-2.0 (`templates/skills/3d-studio/licences/rapier3d.txt`, `Apache-2.0.txt`) |
| `templates/skills/3d-studio/runtime/app/icons.js` | Lucide icon shapes 1.96.0 (SHA-256 `0e72d94e8c2dc33b7c83d70adb0e69b59f3976927340b9088b7177ff31abfee9`) | ISC, some shapes MIT (Feather) (`templates/skills/3d-studio/licences/lucide-static.txt`) |

## Go (kriya-host and kriya-win-guard, `host/`)

| Module | Version | Licence |
|---|---|---|
| `github.com/ebitengine/purego` (kriya-host) | v0.8.4 | Apache-2.0 |

kriya-win-guard (`host/cmd/kriya-win-guard`, the Windows guard) uses the Go standard library only. The Go standard
library and runtime compiled into both: BSD-3-Clause. Check after a change: `go list -m all`, or
`go-licenses report ./...`.

## Downloaded by the installers, or bundled in the native setups (not in this repository)

| Component | How | Licence / terms |
|---|---|---|
| Node.js 24 | `deploy/one/kriya-native.sh` / `kriya-native.ps1`: the official build from nodejs.org, SHA-256 checked against its `SHASUMS256.txt`, into `~/Kriya/engine/node`, only when this computer has no Node.js 24; the macOS `.app` bundles the pinned Node.js 24 build and the Windows setup the Node.js 24 release on its build machine (`scripts/package-macos-native.sh`, `scripts/package-windows-native.ps1`) | MIT; its parts under their own permissive licences (V8 BSD-3-Clause, OpenSSL Apache-2.0, ICU Unicode-3.0, libuv MIT, zlib Zlib, …); the npm CLI bundled with it under the Artistic License 2.0 (one of npm's dependencies, `spdx-exceptions`, is CC-BY-3.0 data). All texts are in Node's `LICENSE` (kept beside it) and in npm's folder. The GPL text in Node's `LICENSE` covers only ICU's Autoconf build scripts, which are not part of the runtime |
| Electron 45.7.0 (https://github.com/electron/electron), the desktop shell's runtime | not in the repository or downloaded by Kriya One at run time: the macOS `.app` and the Windows setup bundle the official prebuilt release from GitHub, pinned and SHA-256 checked (`scripts/package-macos-native.sh`, `scripts/package-windows-native.ps1`), running Kriya's own `desktop/` shell (Apache-2.0) | MIT (Copyright (c) Electron contributors, Copyright (c) 2013-2020 GitHub Inc.; its `LICENSE` ships with the app); it embeds Chromium and Node.js, whose licences are listed in its `LICENSES.chromium.html`, which ships with the app too. Most of Chromium is permissive (Apache-2.0, BSD, MIT, ISC, Unicode, Zlib…); its weak-copyleft parts, shipped unmodified in Electron's prebuilt binaries: FFmpeg (**LGPL-2.1-or-later**, a separate, replaceable shared library: `ffmpeg.dll` on Windows, `libffmpeg.dylib` in the `.app`'s Electron Framework), Blink's WebKit-derived code (LGPL-2.0 / LGPL-2.1), hunspell (MPL-1.1 / GPL-2.0 / LGPL-2.1), Eigen, symphonia, axe-core and Mozilla's NSPR and Windows-certificate code (MPL-2.0), Apple's CF / xnu / configd headers (APSL-2.0) and WTL (Ms-PL); JSZip (MIT or GPL-3.0) and EasyList (GPL-3.0 or CC-BY-SA-3.0) are dual-licensed. Their source: the Chromium release Electron 45.7.0 is built from (https://github.com/electron/electron/blob/v45.7.0/DEPS, https://source.chromium.org/chromium) and FFmpeg's at https://chromium.googlesource.com/chromium/third_party/ffmpeg |
| tmux 3.5a (https://github.com/tmux/tmux), with libevent 2.1.12-stable (https://libevent.org), ncurses 6.5 (https://invisible-island.net/ncurses) and, on macOS, utf8proc 2.9.0 (https://github.com/JuliaStrings/utf8proc) | not in the repository: the macOS `.app` and the Linux AppImage / `.deb` bundle it in `resources/kriya/vendor/tmux` (`Contents/Resources/kriya/vendor/tmux` in the `.app`), built at packaging time from the pinned, SHA-256-checked upstream source tarballs (`scripts/build-tmux.sh`), libevent, ncurses and utf8proc linked statically, with a small set of ncurses terminal descriptions (`share/terminfo`). The one-line install and Windows don't bundle it (they use a tmux already on the computer, if any) | tmux: ISC; libevent: BSD-3-Clause; ncurses: MIT-style (X11) licence; utf8proc: MIT (its Unicode data under the Unicode licence). All four texts ship with the app in `vendor/tmux/licenses/`; the exact sources are listed in `vendor/tmux/VERSION` |
| uv **0.13.15** (https://github.com/astral-sh/uv) and standalone CPython **3.13.18** (`python-build-standalone` `20261215`, https://github.com/astral-sh/python-build-standalone) | not in the repository: bundled in every native installer (macOS `.dmg`, Windows `.exe`, Linux AppImage / `.deb`) at `<appRoot>/vendor/progtools/{uv,python}` at packaging time from pinned, SHA-256-checked upstream releases (`scripts/bundle-progtools.mjs`, `server/progtools-pins.json`). Used only when no Python is already on `PATH`; fallback download available if missing | uv: dual-licensed **Apache-2.0 OR MIT** (`vendor/progtools/licenses/uv-LICENSE.txt`); CPython: **PSF-2.0** (`vendor/progtools/licenses/python-LICENSE.txt`). On Windows it includes, unmodified, Microsoft's `vcruntime140.dll` and `vcruntime140_1.dll` (Copyright (c) Microsoft Corporation), passed on as part of Python under the section "Microsoft Distributable Code" of Python's licence text; source links in `vendor/progtools/licenses/SOURCE.txt` |
| Portable Git **2.56.1**: `desktop/dugite-native` **v2.56.1-1** (https://github.com/desktop/dugite-native) on macOS (`arm64`, `x64`) and Linux (`arm64`, `x64`); Git for Windows **MinGit** **v2.56.1.windows.1** (https://github.com/git-for-windows/git) on Windows (`x64`) | not in the repository: bundled in every native installer at `<appRoot>/vendor/progtools/git` at packaging time from pinned, SHA-256-checked upstream releases (`scripts/bundle-progtools.mjs`, `server/progtools-pins.json`), as a separate, unmodified executable (never linked). Optional third-party helpers (`git-credential-manager` and `git-lfs`) are omitted on macOS/Linux. Used only when no Git is already on `PATH` | **GPL-2.0-only** (Git 2.56.1; see dedicated Git section below). Full notice and source links ship beside the binary in `vendor/progtools/licenses/git-LICENSE.txt` and `vendor/progtools/licenses/SOURCE.txt` (and MinGit's `LICENSE.txt` on Windows) |
| code-server 4.150.0 (https://github.com/coder/code-server: VS Code in the browser) | not in the installers: downloaded at run time the first time VS Code is opened on the canvas (or Settings → VS Code → Download now), the official release for this OS and CPU (macOS arm64/x64, Windows x64, Linux x64/arm64), pinned and SHA-256 checked (`server/vscodeinstall.ts`), into `~/Kriya/vscode`; `KRIYA_VSCODE_DOWNLOAD=0` turns it off (VS Code is then the desktop VS Code on this computer, if any). `KRIYA_CODE_SERVER_DIR` points at a release of one's own | MIT (code-server, Coder Technologies; Code - OSS, Microsoft; its own Node.js, MIT). Checked at every install: the release's `LICENSE` is Coder's MIT licence, the built-in extensions MIT, and no bundled npm package says `SEE LICENSE IN`, `UNLICENSED` or proprietary. Left out: GitHub Copilot's extension, `@vscode/copilot-api` (GitHub's own terms), the Copilot agent runtime's binaries (`@microsoft/copilot-sdk-<platform>`) and the Mermaid preview. Bundled packages under weak copyleft, unmodified: `jschardet` (LGPL-2.1+). npm packages with a known High CVE replaced by the fixed, sha512-pinned release from the npm registry (`tools/vscode/dep-pins.json`: undici, ws, tar). Kriya's built-in extension `kriya-control` (`tools/vscode/kriya-control/`) is Kriya's own code, Apache-2.0 |
| Google Cloud CLI **596.0.2** (https://cloud.google.com/sdk, `gcloud`) | not in the installers: downloaded from `dl.google.com` at run time only when the user presses Install (Settings → Sign-ins → Google Cloud CLI), pinned by size and SHA-256, into `~/Kriya/tools/gcloud`. On Linux and Windows Google's archive has its own Python; on a Mac it has none, so the standalone CPython **3.13.18** of the line above comes with it | Apache-2.0 (`LICENSE` in the archive, with the licences of the parts it bundles); Python: PSF-2.0 |
| gortex (https://github.com/zzet/gortex) | downloaded at run time only when the user turns it on, pinned and checksum-verified | Apache-2.0 |

Programs Kriya One uses when they are already on this computer (it doesn't ship or link to them; each keeps its own
licence): `git`, `tmux`, `ffmpeg`, Graphviz (`dot`), `bwrap` (Bubblewrap), `caddy`, `tailscale`, Chrome / Chromium /
Edge, Xvfb and PulseAudio.

### Open CASCADE Technology (LGPL-2.1-only), inside the 3d-studio skill

The built-in **3d-studio** skill (`templates/skills/3d-studio/`) uses **Open CASCADE Technology 8.0**, compiled to
WebAssembly as `replicad-opencascadejs` 1.2.1, licensed under the **GNU Lesser General Public License, version 2.1
only (LGPL-2.1-only)** with the Open CASCADE Technology Public License Exception 1.0.

- It is shipped unmodified in two separate, replaceable files: `templates/skills/3d-studio/runtime/vendor/occt.js`
  (`replicad_single.js`) and `templates/skills/3d-studio/runtime/vendor/occt.wasm.br` (`replicad_single.wasm`, Brotli-
  compressed without loss). They can be replaced with any compatible build (recompress `.wasm` with
  `zlib.brotliCompressSync`); nothing verifies a signature at run time.
- Full licence texts and attribution ship in `templates/skills/3d-studio/licences/` (`THIRD-PARTY.md`,
  `replicad-opencascadejs.txt`, `opencascade-exception.txt`, and the Emscripten/musl/libc++ texts), and the build
  script copies `licences/` into every generated design folder.
- Source code: Open CASCADE Technology at https://github.com/Open-Cascade-SAS/OCCT and the WebAssembly build recipe at
  https://github.com/sgenoud/replicad (`packages/replicad-opencascadejs`, built with `opencascade.js`).

### FFmpeg (LGPL-2.1-or-later), inside Electron

The desktop apps contain FFmpeg, because Electron's Chromium plays audio and video with it. It is licensed under the
**GNU Lesser General Public License, version 2.1 or later**. It is the FFmpeg build that comes in Electron 45.7.0's
official prebuilt release, unmodified, as a separate shared library that can be replaced:

- **Windows:** `ffmpeg.dll` in the install folder's `shell\` (`%LOCALAPPDATA%\Kriya\One\shell\ffmpeg.dll`).
- **macOS:** `Kriya One.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib`.

Its licence notice, with those of the rest of Chromium, is in Electron's `LICENSES.chromium.html`, which ships with
the app: on Windows `%LOCALAPPDATA%\Kriya\One\shell\LICENSES.chromium.html` (next to `LICENSE.electron.txt`), on
macOS `Kriya One.app/Contents/Resources/licenses/LICENSES.chromium.html` (next to `electron-LICENSE`). The source of
that FFmpeg build is at https://chromium.googlesource.com/chromium/third_party/ffmpeg (the revision is pinned in
https://github.com/electron/electron/blob/v45.7.0/DEPS through Chromium's own DEPS). Kriya One does not link to
FFmpeg itself; the Linux install has no Electron and no FFmpeg (it uses an `ffmpeg` already on the computer, if any).

### Portable Git (GPL-2.0-only), bundled in the native installers

The macOS, Windows and Linux native installers bundle **Git 2.56.1** as a separate, unmodified standalone executable
(Kriya One never links to Git; it invokes it as a child process only when no system/Homebrew/Apple Command Line Tools
Git is already on `PATH`):

- **macOS (`arm64`, `x64`) & Linux (`arm64`, `x64`)**: unmodified Git 2.56.1 from `desktop/dugite-native` `v2.56.1-1`
  (`Contents/Resources/kriya/vendor/progtools/git` on macOS, `resources/kriya/vendor/progtools/git` on Linux).
- **Windows (`x64`)**: unmodified Git for Windows portable MinGit `v2.56.1.windows.1` (`app\vendor\progtools\git`).

Git is licensed under the **GNU General Public License, version 2 only (GPL-2.0-only)**. Its licence notice and source
links ship with every installer in `vendor/progtools/licenses/git-LICENSE.txt` and `vendor/progtools/licenses/SOURCE.txt`.
Source code: https://github.com/git/git/tree/v2.56.1 (upstream build scripts:
https://github.com/desktop/dugite-native/releases/tag/v2.56.1-1 and
https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.1).

### Microsoft Visual C++ runtime (Windows installer only)

Five unmodified files of the Visual C++ runtime 14.44.35211 (`msvcp140.dll`, `msvcp140_1.dll`, `msvcp140_atomic_wait.dll`,
`vcruntime140.dll`, `vcruntime140_1.dll`; Copyright (c) Microsoft Corporation) ship in `app\vendor\vcruntime` and are put
beside the native voice engine, which needs them (`server/winvcruntime.ts`). **Proprietary**: the Microsoft Visual Studio
2022 licence terms, "Distributable Code" (https://learn.microsoft.com/visualstudio/releases/2022/redistribution), which
let a Visual Studio licensee (Community counts) ship them with a program. Taken from Microsoft's own package, pinned by
SHA-256 (`scripts/bundle-vcruntime.mjs`); notice: `app\vendor\vcruntime\NOTICE.txt`.

## Downloaded at run time, on first use (not in this repository)

| Component | When, how and where | Licence / terms |
|---|---|---|
| Claude Code (`@anthropic-ai/claude-code`) | when the Claude Code or Local model engine is picked, or at start when it was used before: npm, the vendor's latest at or above Kriya's floor (`server/enginelatest.ts`; the pin in `server/claudecode.ts` when npm can't be read), npm checking its integrity hash, into `~/Kriya/cli` (`server/engineinstall.ts`) | **proprietary**: Anthropic's terms; the user signs in with their own account |
| Google Antigravity CLI (`agy`) | when the Antigravity engine is picked, or at start when it was used before: Google's official download: the latest from Google's release manifest (at least 1.5.30), its sha512 checked before unpacking (`server/enginelatest.ts`; the pin in `server/agyproto.ts` when the manifest can't be read), into `~/Kriya/bin` | **proprietary**: Google's terms; the user signs in with their own account |
| eSpeak NG, as the `phonemizer` npm package 1.2.1 (eSpeak NG compiled to WebAssembly) | when the Kokoro voice first speaks: the npm registry, pinned and sha512-checked, into the data folder (`server/voiceruntime.ts`), with eSpeak NG's `COPYING` (GPL-3.0) and a `SOURCE.txt` beside it; served to the browser from `/voice-runtime/` | **GPL-3.0-or-later** (eSpeak NG; source: https://github.com/espeak-ng/espeak-ng); the wrapper Apache-2.0 (https://github.com/xenova/phonemizer.js) |
| OpenAI Codex CLI (`@openai/codex` and its platform package) | when the Codex engine is picked, or at start when it was used before: npm, the vendor's latest at or above Kriya's floor (`server/enginelatest.ts`; the pin in `server/codexproto.ts` when npm can't be read), into `~/Kriya/cli` | Apache-2.0; the platform package carries ripgrep (`rg`), MIT / Unlicense |
| OpenCode, Pi, Qwen Code | only when the user presses Download (Settings → Engines → Open source): npm, pinned, into `~/Kriya/cli` | MIT, MIT, Apache-2.0 |
| The native voice engine: ONNX Runtime for Node.js (`onnxruntime-node` + `onnxruntime-common`) **1.31.1**, and **1.19.2** on Intel Macs (the newest with a macOS 12 build), with `@huggingface/transformers` 4.3.2, `@huggingface/jinja` 0.5.10, `@huggingface/tokenizers` 0.2.0 and `kokoro-js` 1.2.1 | when on-device voice is set up (Settings → Voice): the npm registry, pinned and SHA-512 checked (`server/voiceengineinstall.ts`), into `~/Kriya/engine/voice/<version>` | MIT (ONNX Runtime, Microsoft); Apache-2.0 (Transformers.js, jinja, tokenizers, kokoro-js) |
| `agent-desktop` **1.4.1** (https://github.com/vercel-labs/agent-desktop) | only when the signed-in user presses **Set it up** for Companion (Beta), in its window or in Settings → Devices → Machines: official GitHub release archive for this OS and CPU (`darwin` arm64/x64, `win32` x64/arm64, `linux` x64/arm64), pinned URL and SHA-256 verified before unpacking (`tools/desktop/lib/agent-desktop-bin.mjs`), into `~/Kriya/tools/agent-desktop/1.4.1` | **Apache-2.0** (Vercel Labs; no upstream NOTICE file; permissive dependencies: Apache-2.0, MIT, MPL-2.0, Unicode-3.0, Unlicense) |
| The packages of the server for AI agents of a published web app (`templates/webapp-agents/package-lock.json`) | only when the user puts such an app online: npm, pinned with integrity hashes, by Google's build in the user's own project; not installed with Kriya | each one's licence is in that lock file; `limiter` 1.1.5 names none there: MIT (its npm record) |

## Full texts of licences that need a copy

**ONNX Runtime Web** (`web/vendor/voice/`): MIT License, Copyright (c) Microsoft Corporation; the MIT permission notice as quoted for the QR Code Generator below.

**QR Code Generator for JavaScript** (`web/qrcode.mjs`): Copyright (c) 2009 Kazuhiko Arase. Licensed under the MIT
license:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
> permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright
> notice and this permission notice shall be included in all copies or substantial portions of the Software.
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The word "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.

**Lucide** (icon paths in `web/icons.js`, `web/help/help.js`, `brands/kriya/kit.js`): ISC License. Copyright (c) for
portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are
held by Lucide Contributors 2022.

> Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
> granted, provided that the above copyright notice and this permission notice appear in all copies.
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
> INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN
> AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
> PERFORMANCE OF THIS SOFTWARE.

Feather (MIT): Copyright (c) 2013-2022 Cole Bemis; the MIT permission notice as above.

[docs/kriya-one/ENGINE-CLIS.md](docs/kriya-one/ENGINE-CLIS.md) explains the engine CLIs' install, and
[docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md) the models.
