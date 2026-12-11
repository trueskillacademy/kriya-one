# Kriya One: the engines' CLIs

Kriya One's own code is Apache-2.0, and its release carries only what may be redistributed under an open-source
licence. The engines' command-line programs are not in the release: Kriya One installs each one, at the version it
is tested with, the first time it is needed, into folders of its own under the Kriya data folder.

| CLI | Licence | How Kriya One gets it | Where it goes | Version |
|---|---|---|---|---|
| **Claude Code** (`@anthropic-ai/claude-code`, with its native per-platform package) | proprietary (Anthropic's commercial terms; "SEE LICENSE IN README.md") | `npm install -g @anthropic-ai/claude-code@<pin>` from the npm registry, on first use | `~/Kriya/cli` (Kriya's own npm prefix) | `CLAUDE_CODE_VERSION` in `server/claudecode.ts` |
| **Antigravity CLI** (`agy`, Google) | proprietary (Google's terms) | Google's official download (what its installer fetches: one `tar.gz`, pinned build, checked against its sha512), on first use | `~/Kriya/bin/agy` | `AGY_VERSION` / `AGY_BUILD` / `AGY_DOWNLOADS` in `server/agyproto.ts` |
| **Codex CLI** (`@openai/codex`, and its platform package) | **Apache-2.0** | `npm install -g` from the npm registry, on first use | `~/Kriya/cli` | `CODEX_VERSION` in `server/codexproto.ts` |
| OpenCode, Pi, Qwen Code | MIT, MIT, Apache-2.0 | `npm install -g`, only when the user presses Download (Settings → Engines → Open source); Uninstall removes it | `~/Kriya/cli` | `server/opencodeproto.ts`, `piproto.ts`, `qwenproto.ts` |
| gortex | Apache-2.0 | downloaded when the user turns it on, pinned, checksum-checked | the data folder | `server/onecodetools.ts` |

Kriya One never installs into or changes a CLI you installed yourself elsewhere (a global npm prefix, Homebrew):
its own copies live in `~/Kriya/cli` and `~/Kriya/bin` (Windows: under `%USERPROFILE%\Kriya`).

## How the install works (`server/engineinstall.ts`)

- **When**: the first time an engine is needed. Picking it in setup's Engine step or opening it in Settings → Assistant
  → Engines starts the install; its sign-in box shows "Installing Claude Code …" with what npm (or the download) is
  doing, and the sign-in buttons appear once it is done. At every start, before the assistant starts, Kriya One
  installs the CLI of the engine the assistant runs on (Claude Code for **Local model** too: it runs Claude Code on
  the local model), of the engines workers use by default, and of every engine signed in before.
- **As whom**: you (Kriya One runs as your user). The sign-ins (`~/.claude`, `~/.codex`, `~/.gemini`) are not touched.
- **Retry**: a failed try is tried once more by itself; then the box says why (the end of the output) with **Retry**.
  The full log is `~/Kriya/<name>/agent/.one/engine-install/<cli>.log`.
- **Offline**: before downloading, Kriya One checks it can reach the host (`registry.npmjs.org`,
  `storage.googleapis.com`). If not, the box says so (Kriya One doesn't include Claude Code, which is proprietary; it
  installs it the first time it's needed) and asks to connect this computer to the internet and press Retry. At start
  it is tried again every 10 minutes, and the assistant restarts on it once it is there.
- **Versions**: each CLI is pinned to the version Kriya One is tested with. An older one (an update of Kriya One with a
  newer pin) shows "Update to <pin>" in its box and is updated at the next start; a newer one (updated by hand) is
  kept. Claude Code's own auto-updater stays off (`DISABLE_AUTOUPDATER=1`), so is agy's.
- **Where installs happen**: in an installed Kriya One (`KRIYA_RUNTIME=native`), or with `UPA_ENGINE_INSTALL=1`;
  `UPA_ENGINE_INSTALL=0` turns them off (then the CLIs must be on the PATH, as on a dev machine).

## The browser voice: eSpeak NG

Kokoro (one of the in-browser voices) pronounces English with eSpeak NG, which is GPL-3.0-or-later. It is not in
Kriya One's code or release either: the server downloads it on first use, with its licence and a link to its source
beside it. [browser-voice.md → Libraries and weights](browser-voice.md#libraries-and-weights).
