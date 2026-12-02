# Kriya One: the engines' CLIs, and what the image ships (0.4.8-rc.3)

Kriya One's own code is Apache-2.0. Its container image carries only what may be redistributed in it under an
open-source licence. The engines' command-line programs are handled as follows.

| CLI | Licence | In the image? | How Kriya One gets it | Where it goes | Version |
|---|---|---|---|---|---|
| **Claude Code** (`@anthropic-ai/claude-code`, with its native per-platform package) | proprietary (Anthropic's commercial terms; "SEE LICENSE IN README.md") | **no** | `npm install -g @anthropic-ai/claude-code@<pin>` from the npm registry, on first use | `~/.npm-global/bin/claude` in the home volume (`/home/agent` = `~/Kriya/<name>/home`) | `CLAUDE_CODE_VERSION` in `server/claudecode.ts` |
| **Antigravity CLI** (`agy`, Google) | proprietary (Google's terms) | **no** | Google's official download (what its installer fetches: one `tar.gz`, pinned build, checked against its sha512), on first use | `~/.local/bin/agy` in the home volume | `AGY_VERSION` / `AGY_BUILD` / `AGY_DOWNLOADS` in `server/agyproto.ts` |
| **Codex CLI** (`@openai/codex`, and its platform package `@openai/codex-linux-<arch>`) | **Apache-2.0** (both; checked with `npm view … license`) | **yes** | `npm install -g` at build time (`docker/one.Dockerfile`) | `/usr/local/bin/codex` | `CODEX_VERSION` in `server/codexproto.ts` |
| Modern Web Guidance CLI (`modern-web-guidance`) | Apache-2.0 | yes | npm tarball, pinned, sha512-checked | `/usr/local` | `MWG_VERSION` in `docker/one.Dockerfile` |
| Playwright + its Chromium | Apache-2.0; Chromium BSD-3-Clause and others | yes | npm + Playwright's download | `/usr/local`, `/opt/ms-playwright` | `PLAYWRIGHT_VERSION` |
| gortex | Apache-2.0 | no (downloaded when the user turns it on) | pinned, checksum-checked | data volume | `server/onecodetools.ts` |

The other programs in the image come from Ubuntu's archive (GPL, LGPL, MIT, EPL… each with its copyright file under
`/usr/share/doc`), Node.js (MIT), uv (MIT/Apache-2.0) and the Go-built `kriya-host` (Kriya's own, Apache-2.0).

## How the install works (`server/engineinstall.ts`)

- **When**: the first time an engine is needed. Picking it in setup's Engine step or opening it in Settings → Assistant
  → Engines starts the install; its sign-in box shows "Installing Claude Code 2.1.322…" with what npm (or the download)
  is doing, and the sign-in buttons appear once it is done. At every start, before the assistant starts, Kriya One
  installs the CLI of the engine the assistant runs on (Claude Code for **Local model** too: it runs Claude Code on
  the local model), of the engines workers use by default, and of every engine signed in before.
- **As whom**: the session user (`agent`), so the files are the user's, in the home volume. The sign-ins
  (`~/.claude`, `~/.codex`, `~/.gemini`) are not touched.
- **Retry**: a failed try is tried once more by itself; then the box says why (the end of the output) with **Retry**.
  The full log is `~/Kriya/<name>/data/.one/engine-install/<cli>.log`.
- **Offline**: before downloading, Kriya One checks it can reach the host (`registry.npmjs.org`,
  `storage.googleapis.com`). If not: "This Kriya One can't reach registry.npmjs.org, so Claude Code can't be
  downloaded. Kriya One doesn't include Claude Code (proprietary); it installs it the first time it's needed. Connect
  this machine to the internet and press Retry." At start it is tried again every 10 minutes, and the assistant
  restarts on it once it is there.
- **Versions**: each CLI is pinned to the version Kriya One is tested with. An older one in the volume (an update of
  Kriya One with a newer pin) shows "Update to <pin>" in its box and is updated at the next start; a newer one (updated
  by hand) is kept. Claude Code's own auto-updater stays off (`DISABLE_AUTOUPDATER=1`), so is agy's.
- **Where installs happen**: only inside the Kriya One container (`KRIYA_ONE_CONTAINER=1`), or with
  `UPA_ENGINE_INSTALL=1`; `UPA_ENGINE_INSTALL=0` turns them off (then the CLIs must be on the PATH, as on a dev machine).

## Upgrading from 0.4.7 or 0.4.8-rc.1/rc.2

Those images had Claude Code in `/usr/local/bin` and agy in `/usr/local/bin/agy`. After the update they are gone from
the image; at the first start Kriya One finds the sign-ins in the home volume and installs Claude Code (and agy, if it
was used) into the volume before the assistant starts (a minute or two; the log says
`kriya-one: installing Claude Code 2.1.322 (at start)`). Nothing has to be signed in again. Offline at that first
start: the panel opens, the engine's box says it is waiting for the internet, and it installs once it can.

## Building the image

`docker/build-one.sh` builds the base (`docker/agent.Dockerfile`) with `--build-arg WITH_CLAUDE_CODE=0` (also its
default), and `docker/one.Dockerfile` fails if its base has Claude Code or agy. Don't publish an image built otherwise.

## The browser voice: eSpeak NG

Kokoro (one of the in-browser voices) pronounces English with eSpeak NG, which is GPL-3.0-or-later. It is not in
Kriya One's code or image either: the server downloads it on first use, with its licence and a link to its source
beside it. [browser-voice.md → Libraries and weights](browser-voice.md#libraries-and-weights).
