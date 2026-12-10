# Third-party licences

Kriya One's own code is under the Apache License 2.0 ([LICENSE](LICENSE)). This file lists the third-party components
it uses: the npm packages installed with it, the files bundled in this repository, the Go module kriya-host uses, and
what the container image installs when it is built (not stored in this repository). The models it downloads at run
time are in [docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md).

Regenerate the npm table after a dependency change: `npm ls --omit=dev --all --parseable` and each package's
`license` field (the method used for this file), or `npx license-checker --production --summary`.

## npm packages (runtime dependencies and everything they pull in)

| Package | Version | Licence |
|---|---|---|
| `accepts` | 2.0.0 | MIT |
| `ajv` | 8.20.0 | MIT |
| `ajv-formats` | 3.0.1 | MIT |
| `body-parser` | 2.3.0 | MIT |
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
| `cross-spawn` | 7.0.6 | MIT |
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
| `fast-uri` | 3.1.8 | BSD-3-Clause |
| `finalhandler` | 2.1.1 | MIT |
| `forwarded` | 0.2.0 | MIT |
| `fresh` | 2.0.0 | MIT |
| `function-bind` | 1.1.2 | MIT |
| `get-intrinsic` | 1.3.0 | MIT |
| `get-proto` | 1.0.1 | MIT |
| `gopd` | 1.2.0 | MIT |
| `hasown` | 2.0.4 | MIT |
| `has-symbols` | 1.1.0 | MIT |
| `hono` | 4.13.13 | MIT |
| `@hono/node-server` | 2.1.5 | MIT |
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
notices in `node_modules/chrome-devtools-mcp/out/Default/gen/src/third_party/THIRD_PARTY_NOTICES` (kept in the
image) and its own `LICENSE` (Apache-2.0). Bundled: the MCP SDK, Puppeteer (`puppeteer-core`, `@puppeteer/browsers`),
Chrome DevTools frontend code (`devtools-frontend`, `@paulirish/trace_engine`), Lighthouse and its parts, zod, yargs,
ws and others: Apache-2.0, MIT, ISC, BSD-3-Clause, BSD-2-Clause, 0BSD, and **axe-core 4.14.0 under MPL-2.0**
(file-level copyleft; shipped unmodified inside the Lighthouse bundle; its source: https://github.com/dequelabs/axe-core
at v4.14.0). Installed only into the image's `node_modules` (about 11.6 MB); it runs only when the user turns Web
DevTools on. Dev-only: `typescript` (Apache-2.0), `@types/node` (MIT).

## Bundled in this repository

| Path | Component | Licence |
|---|---|---|
| `web/pdfview/pdfjs-4.10.38/` | PDF.js 4.10.38 (Mozilla) | Apache-2.0 (its `LICENSE` beside it) |
| `web/pdfview/pdfjs-4.10.38/cmaps/` | Adobe CMaps (part of the PDF.js distribution) | BSD-3-Clause (`cmaps/LICENSE`) |
| `web/pdfview/pdfjs-4.10.38/standard_fonts/` | Foxit fonts (PDFium) and Liberation Sans (part of the PDF.js distribution) | BSD-3-Clause (`LICENSE_FOXIT`), SIL Open Font License 1.1 (`LICENSE_LIBERATION`) |
| `web/fonts/` | IBM Plex Sans and Mono, Roboto Slab, Chakra Petch, JetBrains Mono (latin subsets, woff2, from Google Fonts), self-hosted for canvas pages | SIL Open Font License 1.1 (`web/fonts/LICENSES.md`) |
| `web/qrcode.mjs` | QR Code Generator for JavaScript, Copyright (c) 2009 Kazuhiko Arase | MIT (notice in the file; text below) |
| `web/icons.js`, `web/help/help.js`, `brands/kriya/kit.js` (inlined icon paths) | Lucide icons (lucide.dev), Copyright (c) Lucide Contributors; parts from Feather, Copyright (c) Cole Bemis | ISC (Lucide), MIT (Feather); texts below |
| `web/vendor/voice/voicelibs.js` | Transformers.js 4.3.2 with the ONNX Runtime Web it bundles | Apache-2.0 / MIT |
| `web/vendor/voice/ort-wasm-simd-threaded.asyncify.*`, `web/vendor/voice/ort-wasm/`, `web/vendor/voice/ort-jspi/` | ONNX Runtime Web | MIT |
| `web/vendor/voice/kokorolibs.js` | kokoro-js 1.2.1, with a stub in place of its `phonemizer` package: **eSpeak NG is not included** | Apache-2.0. Loaded only when the Kokoro voice is chosen. |
| `web/vendor/voice/supertonic-helper.js` | Supertone's web helper for Supertonic | MIT |
| `web/vendor/voice/kitten-g2p-en.tsv` | English word → IPA table merged from misaki (`us_gold`, `us_silver`) and CMUdict | Apache-2.0 (misaki), BSD-2-Clause (CMUdict) |
| `web/vendor/voice/LICENSES.txt` | the full licence texts of the packages above | – |
| `web/vendor/zonos3/` | Zyphra ZONOS3-Mini web engine | MIT (its `LICENSE` beside it) |
| `host/assets/u2-0.4.1-loopback.jar` | openatx android-uiautomator-server 0.4.1, patched (`host/u2/`) | MIT (`host/u2/LICENSE`) |
| `host/assets/scrcpy-server-v5.0.1`, `tools/android-device/vendor/scrcpy-server-v5.0.1` | scrcpy server v5.0.1 (Genymobile) | Apache-2.0 |

## Go (kriya-host, `host/`; kriya-one-panel, `deploy/one/panel/`)

| Module | Version | Licence |
|---|---|---|
| `github.com/ebitengine/purego` (kriya-host) | v0.8.4 | Apache-2.0 |

kriya-one-panel uses the Go standard library only (no `require` in its `go.mod`). The Go standard library and runtime
compiled into both: BSD-3-Clause. Check after a change: `go list -m all` in each module, or `go-licenses report ./...`.

## Installed into the container image at build time (not in this repository)

`docker/agent.Dockerfile` and `docker/one.Dockerfile` download these when the image is built. They are not part of
this repository and keep their own licences and terms. Only open-source components are built into the image; the
proprietary engine CLIs are downloaded on first use instead (next section). **Before publishing a built image, check
that each one may be redistributed in it.**

| Component | How | Licence / terms |
|---|---|---|
| Ubuntu 24.04 base and its packages (tmux, git, ffmpeg, Python, fonts, Xvfb, PulseAudio, Graphviz, poppler-utils, …) | apt | various open-source licences (GPL, LGPL, MIT, EPL, …); see `/usr/share/doc/*/copyright` in the image (kept: the image's dpkg excludes drop other docs, not these). About 220 of the ~310 source packages are under the GPL or LGPL: see "FFmpeg, and the image's GPL and LGPL packages" below and docs/LICENSES-IN-IMAGE.md |
| Node.js 24 | official image | MIT and others |
| uv | official image | MIT / Apache-2.0 |
| Playwright and its Chromium build | npm, Playwright's download | Apache-2.0 (Playwright); Chromium: BSD-3-Clause and others |
| OpenAI Codex CLI (`@openai/codex` and its platform package `@openai/codex-linux-<arch>`) | npm, pinned | Apache-2.0; the platform package carries ripgrep (`rg`), MIT / Unlicense |
| Modern Web Guidance (`modern-web-guidance`) | npm tarball, pinned and checksum-verified | Apache-2.0 |
| Firebase CLI (`firebase-tools` 15.38.1), in `/usr/local/lib/node_modules/firebase-tools` (`/usr/local/bin/firebase`) | npm tarball, pinned and sha512-verified (`docker/one.Dockerfile`, `--ignore-scripts`), root-owned; its bundled `tar` 7.x is replaced with sha512-pinned `tar` 8.1.5 (`docker/vscode/deps.mjs`) | MIT (Google / Firebase). Its transitive npm dependencies are permissive open-source licences (MIT, Apache-2.0, ISC, BSD-2-Clause, BSD-3-Clause, BlueOak-1.0.0, CC0-1.0, Python-2.0); zero copyleft |
| code-server 4.146.0 (coder/code-server: VS Code 1.146 in the browser), in `/opt/code-server` | GitHub release per platform, pinned and sha256-verified (`docker/one.Dockerfile`); run with the image's Node 24. Left out: its bundled Node, the GitHub Copilot chat extension and agent runtime, `@vscode/copilot-api` (GitHub's proprietary terms) and the Mermaid preview | MIT (code-server, Coder Technologies; Code - OSS, Microsoft). Its own `ThirdPartyNotices.txt` (kept in `/opt/code-server/`) lists what it bundles: MIT, ISC, BSD, Apache-2.0, BlueOak-1.0.0, PSF-2.0 (argparse) and LGPL-2.1+ (jschardet, unmodified JavaScript). Extensions only from Open VSX, installed by the user into the home volume, under their own licences. Kriya's built-in extension `kriya-control` (`docker/vscode/kriya-control/`) is Kriya's own code, Apache-2.0 |
| gortex (https://github.com/zzet/gortex) | downloaded at run time only when the user turns it on, pinned and checksum-verified | Apache-2.0 |

## Downloaded at run time, on first use (not in this repository or the image)

| Component | When, how and where | Licence / terms |
|---|---|---|
| Claude Code (`@anthropic-ai/claude-code`) | when the Claude Code or Local model engine is picked, or at start when it was used before: npm, pinned (`server/claudecode.ts`), into `~/.npm-global` in the home volume (`server/engineinstall.ts`) | **proprietary**: Anthropic's terms; the user signs in with their own account |
| Google Antigravity CLI (`agy`) | when the Antigravity engine is picked, or at start when it was used before: Google's official download, pinned and sha512-checked (`server/agyproto.ts`), into `~/.local/bin` in the home volume | **proprietary**: Google's terms; the user signs in with their own account |
| eSpeak NG, as the `phonemizer` npm package 1.2.1 (eSpeak NG compiled to WebAssembly) | when the Kokoro voice first speaks: the npm registry, pinned and sha512-checked, into the data volume (`server/voiceruntime.ts`), with eSpeak NG's `COPYING` (GPL-3.0) and a `SOURCE.txt` beside it; served to the browser from `/voice-runtime/` | **GPL-3.0-or-later** (eSpeak NG; source: https://github.com/espeak-ng/espeak-ng); the wrapper Apache-2.0 (https://github.com/xenova/phonemizer.js) |

## Downloaded by the installer's engine setup (not in this repository or the image)

On a machine without a working Docker, `deploy/one/install.sh` downloads these into the user's own `~/Kriya/engine`
(macOS: Colima, Lima, the docker CLI; Linux and WSL: Docker's static binaries and rootless extras; pinned versions and
sha256s at the top of `install.sh`, checked against each project's published checksums by `scripts/engine-pins.mjs`).
They are separate programs Kriya One runs; it doesn't link to them.

| Component | Where from | Licence |
|---|---|---|
| Colima 0.10.3 (`colima-Darwin-arm64` / `colima-Darwin-x86_64`), https://github.com/abiosoft/colima | the project's GitHub release, sha256 from its `.sha256sum` files | MIT |
| Lima 2.3.0 (`lima-2.3.0-Darwin-arm64.tar.gz` / `-x86_64.tar.gz`: limactl, its guest agent, templates), https://github.com/lima-vm/lima | the project's GitHub release, sha256 from its `SHA256SUMS` | Apache-2.0 (its licence and notices in `~/Kriya/engine/share/doc/lima/`) |
| docker CLI 29.10.1, static macOS build (`docker-cli_29.10.1.tgz`), https://github.com/docker/cli | https://download.docker.com/mac/static/stable/{aarch64,x86_64}/, sha256 from its `.sha256` files | Apache-2.0 |
| Docker 29.10.1, static Linux build (`docker-29.10.1.tgz`: docker, dockerd, containerd, runc, docker-init, docker-proxy, ctr) and `docker-rootless-extras-29.10.1.tgz` (rootlesskit, dockerd-rootless.sh), https://github.com/moby/moby, https://github.com/rootless-containers/rootlesskit | https://download.docker.com/linux/static/stable/{x86_64,aarch64}/, sha256 from its `.sha256` files | Apache-2.0 (runc, containerd, rootlesskit: Apache-2.0; docker-init is tini, MIT) |

Colima's first start also downloads its own Linux VM image (Ubuntu-based, from Colima's `colima-core` releases),
which Colima checks itself.

## FFmpeg, and the image's GPL and LGPL packages

**What is in the image.** `/usr/bin/ffmpeg` (and `ffprobe`) is Ubuntu 24.04's unmodified `ffmpeg` package, installed
by `docker/agent.Dockerfile` with `apt-get`. Ubuntu builds it with `--enable-gpl`, linking GPL libraries, so **the
ffmpeg program as a whole is under the GNU GPL, version 2 or later** (parts GPL-3+); FFmpeg's own libraries are
LGPL-2.1+. Kriya One uses these encoders: `libmp3lame` (MP3 for the audio-summary skill and spoken replies,
`server/audiorender.ts`, `server/voice.ts`), the native `aac` (M4A), `libopus` (Ogg/WebM Opus), PCM (WAV) and `mjpeg`
(file-downloader's video stills).

| Component | Binary package (version in 0.4.8) | Licence | Ubuntu source package = version |
|---|---|---|---|
| FFmpeg (the `ffmpeg`/`ffprobe` programs, built with `--enable-gpl`) | `ffmpeg` 7:6.1.1-3ubuntu5 | **GPL-2.0-or-later** as built (parts GPL-3+); see its copyright file | `ffmpeg` = 7:6.1.1-3ubuntu5 |
| FFmpeg's libraries | `libavcodec60`, `libavformat60`, `libavfilter9`, `libavdevice60`, `libavutil58`, `libswscale7`, `libswresample4`, `libpostproc57` 7:6.1.1-3ubuntu5 | LGPL-2.1-or-later on their own, except `libpostproc` (GPL-2.0-or-later); as built here, linked with the GPL libraries below, GPL-2.0-or-later | `ffmpeg` = 7:6.1.1-3ubuntu5 |
| x264 (H.264 encoder) | `libx264-164` 2:0.164.3108+git31e19f9-1 | **GPL-2.0-or-later** | `x264` = 2:0.164.3108+git31e19f9-1 |
| x265 (HEVC encoder) | `libx265-199` 3.5-2build1 | **GPL-2.0-or-later** | `x265` = 3.5-2build1 |
| vid.stab | `libvidstab1.1` 1.1.0-2build1 | **GPL-2.0-or-later** | `libvidstab` = 1.1.0-2build1 |
| Rubber Band | `librubberband2` 3.3.0+dfsg-2build1 | **GPL-2.0-or-later** | `rubberband` = 3.3.0+dfsg-2build1 |
| ZVBI | `libzvbi0t64` 0.2.42-2 | GPL-2.0-or-later / LGPL-2.0-or-later (parts) | `zvbi` = 0.2.42-2 |
| LAME (MP3 encoder) | `libmp3lame0` 3.100-6build1 | LGPL-2.0-or-later | `lame` = 3.100-6build1 |
| Opus, libvpx, dav1d | `libopus0` 1.4-1build1, `libvpx9` 1.14.0-1ubuntu2.3, `libdav1d7` 1.4.1-1build1 | BSD-3-Clause, BSD-3-Clause, BSD-2-Clause | `opus` = 1.4-1build1, `libvpx` = 1.14.0-1ubuntu2.3, `dav1d` = 1.4.1-1build1 |

Every other Debian package in the image, with its version, source package and licences, is in
[docs/LICENSES-IN-IMAGE.md](docs/LICENSES-IN-IMAGE.md) (generated from the image by `scripts/licenses-in-image.mjs`).

**Where the corresponding source is.** Each of these is an unmodified package of the Ubuntu 24.04 ("noble") archive:
`apt-get source ffmpeg=7:6.1.1-3ubuntu5` (and `x264`, `x265`, `libvidstab`, `rubberband`, `zvbi`, `lame` at the
versions above; `deb-src` enabled), or `https://launchpad.net/ubuntu/+source/<source>/<version>` (e.g.
https://launchpad.net/ubuntu/+source/ffmpeg/7:6.1.1-3ubuntu5); versions the archive has replaced stay on
https://snapshot.ubuntu.com. `scripts/image-sources.sh IMAGE OUTDIR --fetch` downloads the exact source packages of
every GPL/LGPL package in a given image, and the release publishes that set next to the images (docs/RELEASING.md).
NOTICE carries the written offer.

**Decision (0.4.8, by the maintainers): keep Ubuntu's GPL build of FFmpeg, unmodified, and document it.**

- It stays a separate program: Kriya One runs `ffmpeg` only as a subprocess (`execFile`/`spawn` in
  `server/audiorender.ts`, `server/voice.ts`, `tools/file-downloader/mcp.mjs`, `tools/web-browser/lib/audio.mjs`),
  passing files and pipes. Checked for 0.4.8: no Kriya One code, and no npm package in its production tree, links to
  libav* (no native FFmpeg bindings, no FFmpeg WebAssembly). The Apache-2.0 code and the GPL program are an
  **aggregate** on one image ("mere aggregation", GPL-2.0 §2; "aggregate", GPL-3.0 §5), so the GPL doesn't extend to
  Kriya One's code, and this repository contains no FFmpeg or other GPL code.
- The image keeps each package's licence text at `/usr/share/doc/<package>/copyright` (the image's dpkg excludes drop
  other documentation, not these; `scripts/layer-scan.sh` checks ffmpeg's).
- The same terms apply to the rest of the Ubuntu base (bash, coreutils, tar, git, gcc and binutils, iptables, sudo, …:
  about 220 of its source packages are GPL or LGPL), so they are met for all of them the same way: the licence texts
  in the image, the source published with each release, and the written offer.

## Full texts of licences that need a copy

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
