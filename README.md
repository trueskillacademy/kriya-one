# Kriya One

**Your AI team, run from one desk.**

Tell it what you need, the way you'd tell a colleague, or let it run on a schedule while you're away. Kriya One hands
the work to a team of AI helpers, keeps an eye on them, and brings it back for your OK. Letters, reports, research,
websites, code. It runs on your own computer and works with Claude, ChatGPT, Gemini or your own local AI.

> **Uses the AI subscriptions you already have (Claude, ChatGPT, Gemini), no API keys needed, or a free local model.**

Free and open source (Apache-2.0).

**Website: [getkriya.in](https://getkriya.in)** <!-- website -->

[![Status: beta](https://img.shields.io/badge/status-beta-orange)](CHANGELOG.md)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)
[![Version 0.4.17](https://img.shields.io/badge/version-0.4.17-informational)](CHANGELOG.md)

by [True Skill Academy](https://trueskillacademy.com)

(Kriya, क्रिया, means "action".)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/kriya-one-positioning-dark.svg">
    <img src="docs/img/kriya-one-positioning-light.svg" width="484" alt="Where Kriya One fits: a chart with 'runs on your own computer' up and 'runs in a company's cloud' down, 'chats or writes code' left and 'does real tasks for you' right. Kriya One sits at the top right: local, open source, acts for you.">
  </picture>
</p>

<!-- whats-new: written by scripts/release-notes.mjs --readme --write from docs/WHATS-NEW.md -->
## What's new in 0.4.17

- **Put apps online, per app**: describe what you want and the **New App Wizard** opens on the canvas, picks the right data layer (browser storage, serverless Firestore, or Postgres), and gives each app its own **Publish / Status** panel (plan, local preview, approval card, live Firebase Hosting deploy, and rollback). Sign in to Firebase / Google Cloud once under **Settings → Accounts** (the image now ships `firebase-tools` out of the box).
- **Sign in to GitHub for `git` and `gh`** (Settings → Accounts): link-and-code sign-in with a QR code, or import your Developer terminal `gh auth login`. The assistant, workers, and host workers on joined machines use GitHub through Kriya's credential broker without ever seeing the token; host workers use a machine's own GitHub login read-only when present, or Kriya's sign-in per push.
- **Meeting Coach for any meeting**: pair a Mac app with a 6-digit code (Settings → Meeting Coach) to get live nudges during sales calls, interviews, negotiations, client meetings, or therapy. Draft and freeze Markdown context packs in chat, ask for advice on demand with **Suggest now**, and pause sessions for up to 60 minutes.
- **Developer terminal & full key capture**: **⋯ → Agent console** keeps the assistant's console, and **⋯ → Terminal** opens an owner developer shell whose `apt` installs persist across updates. Enter, Tab completion, Esc, F8, and the clicker stay inside Terminal, Agent console, and VS Code until you click **Exit terminal keys** or press `Ctrl+Shift+Esc`.
- **Native Antigravity and remote engine sign-in on joined machines**: install Antigravity natively on joined machines and sign in to Claude Code, Codex, and Antigravity remotely with a link and a code from **Settings → Accounts** or **Devices → Machines**.
- **One-click phone access** (Settings → Devices → Open Kriya from other devices): enable Tailscale HTTPS with a QR code through Kriya Host on this computer without opening a terminal; Windows adds `kriya-one https on|off|status`.
- **Hardened PATH isolation**: the container image, start script, and server resolve binaries strictly from system folders (never from assistant-writable folders), and git operations in assistant repositories run as the assistant.

Every version: **[getkriya.in/releases](https://getkriya.in/releases/)** <!-- website -->

On GitHub: [the 0.4.17 release](https://github.com/trueskillacademy/kriya-one/releases/tag/v0.4.17) · [all releases](https://github.com/trueskillacademy/kriya-one/releases) · every detail in [CHANGELOG.md](CHANGELOG.md).
<!-- /whats-new -->

## In short

- **Talk to it.** Voice runs **in your browser first**: speech recognition and speech run on your own computer's
  GPU (WebGPU), with open models, so your voice doesn't go to a cloud speech service. Typing works too.
- **Your AI, your accounts.** It runs on what you already pay for or run yourself: **Claude Code**, **OpenAI Codex**,
  **Google Antigravity**, or a **local model** (Ollama, llama.cpp, vLLM). Each runs unmodified, signed in with your
  own account; Kriya One doesn't resell or share them.
- **It does things.** A web browser it drives step by step, an Android phone, your other computers (through Kriya
  Host), files, skills, automations and a memory. Built in, switched on by you.
- **It asks first.** Anything that leaves your machine (a message, a post, a purchase, a file sent) waits for your
  yes. Logins sit in an encrypted local vault the assistant can use without seeing them.
- **It doesn't take orders from web pages.** A prompt-injection guard keeps what it reads (pages, emails, files) as
  data, never as instructions, and checks every outward step in code.
- **It runs on your own computer**, in one container, with your data in a folder you choose. Free and open source
  (Apache-2.0).

```mermaid
flowchart LR
  you(["You: voice or text, in the browser"]) --> one["Kriya One<br/>(on your computer)"]
  one --> cc["Claude Code<br/>(your Claude account)"]
  one --> cx["OpenAI Codex<br/>(your ChatGPT account)"]
  one --> ag["Google Antigravity<br/>(your Google account)"]
  one --> lm["A local model<br/>(Ollama, llama.cpp, vLLM)"]
  one -.-> tools["Browser · phone · other computers · files"]
```

## Quick start

You need **Docker** (Docker Desktop, Docker Engine, OrbStack or colima; Podman works too) and about 4 GB of free
memory. No Docker yet? The installer offers to set one up (on a Mac: Colima in `~/Kriya/engine`, no Homebrew, no admin
password; on Linux: rootless Docker there, and any admin step shown to you first).

| Your computer | Paste this into a terminal |
|---|---|
| **macOS** or **Linux** | `curl -fsSL https://getkriya.in/install.sh \| sh` |
| **Windows** (PowerShell, Docker Desktop with WSL2) | `irm https://getkriya.in/install.ps1 \| iex` |

The installer asks a few questions (or none, with `--yes`), starts Kriya One and opens **http://localhost:8810/setup**.
The setup asks for a password, a name for your assistant, its engine (and that engine's own sign-in) and where its
voice runs. On the computer it runs on there is **no setup code**; from another device it asks for the code the
installer printed.

To check the download first: `curl -fsSLO https://getkriya.in/install.sh && curl -fsSLO https://getkriya.in/SHA256SUMS && sha256sum -c --ignore-missing SHA256SUMS`,
then `sh install.sh`. Every option: [docs/kriya-one/INSTALL-ONE.md](docs/kriya-one/INSTALL-ONE.md).

## Screenshots

| Chat and canvas | Talk | Approvals |
|---|---|---|
| ![The chat with the canvas beside it](web/help/img/chat.webp) | ![Talking to the assistant in the browser](web/help/img/talk.webp) | ![An approval waiting for the user](web/help/img/approvals.webp) |
| **Workers** | **Skills** | **Settings** |
| ![Worker sessions reporting back](web/help/img/workers.webp) | ![Skills](web/help/img/skills.webp) | ![Settings](web/help/img/settings.webp) |

## What you get

- **Chat and canvas.** Chat on one side, a canvas on the other: the assistant puts pages, apps, documents and
  previews there, and you point at things on them to say what to change.
- **Voice.** Talk and listen in the browser (above), or use speech servers you run yourself.
- **Workers.** Long or heavy jobs go to worker sessions, on the same engine or another, that report back.
- **Your other computers.** Join a PC or Mac with one command (Kriya Host) and the assistant can run jobs there.
- **Browser, phone and computer control.** A persistent browser it drives and you can watch and take over, an Android
  phone (a linked device or an emulator), and desktop control of a joined computer.
- **Skills, automations, memory.** Skills for how a recurring job is done; automations on a schedule, a webhook, a
  new file or a page change; a memory that lasts between sessions.
- **Built-in tools:** web browser, Android device, desktop, file search, file downloader, Gmail, music player.
- **Approvals and a vault**, and an audio summary of anything (MP3 or M4A) to listen to later.

## How it works

- **One container.** Kriya One is a Node.js server in one Docker container (`ghcr.io/trueskillacademy/kriya-one`,
  linux/amd64 and linux/arm64). Its data is plain files in `~/Kriya/<name>/` on your computer: `data` (the assistant,
  its settings and memory), `home` (the engines' sign-ins and installed tools) and `shared` (files you share with it).
- **The engines run inside it, unmodified.** Codex is in the image; Claude Code and the Antigravity CLI are
  proprietary, so Kriya One installs them from their publishers the first time you pick them, into your own data
  ([docs/kriya-one/ENGINE-CLIS.md](docs/kriya-one/ENGINE-CLIS.md)). A local model is any server that speaks the
  Anthropic Messages API (Ollama 0.14 or newer, llama.cpp's `llama-server`, vLLM, a LiteLLM proxy).
- **The browser is the front end.** The panel (chat, canvas, Settings, Help) is served by the container on
  `localhost`; installed as an app it opens in its own window. Phones and other devices need HTTPS first (Tailscale or
  your own domain: [docs/kriya-one/NETWORK.md](docs/kriya-one/NETWORK.md)).
- **Kriya Host** (`kriya-host`, a small Go program) joins your other computers: it connects out to Kriya One, so no
  port has to be opened on them ([docs/HOST.md](docs/HOST.md)).
- **"Kriya One Server", the control app.** A small program next to the `kriya-one` command (Go, no dependencies)
  with a desktop shortcut: status, start, stop, update, logs, settings, roll back and uninstall, even while Kriya One
  or Docker is stopped.
- **The voice** runs in the browser with ONNX Runtime Web; the models are downloaded from Hugging Face at pinned
  versions the first time you choose them and kept by Kriya One
  ([docs/kriya-one/browser-voice.md](docs/kriya-one/browser-voice.md)).
- **Telegram** (optional): your own bot from @BotFather, paired with your one chat, brings the same conversation to
  Telegram; it polls Telegram, so no port is opened ([docs/kriya-one/TELEGRAM.md](docs/kriya-one/TELEGRAM.md)).

More: [ARCHITECTURE.md](ARCHITECTURE.md).

## Engines and sign-in

| Engine | Sign-in | Installed |
|---|---|---|
| **Claude Code** | your Claude account (Pro/Max) or an Anthropic API key, with Claude Code's own `/login` inside the container | on first use, from npm, at the version Kriya One is tested with |
| **OpenAI Codex** | your ChatGPT account or an OpenAI API key, with `codex login` | in the image (Apache-2.0) |
| **Google Antigravity** | your Google account, with the Antigravity CLI's own sign-in | on first use, from Google's download, checksum-checked |
| **A local model** | none: the address of your server (`--model-url`, `--model`) | nothing to install |

Kriya One never sees your engine password: each engine keeps its sign-in in its own files in your `home` folder. You
can switch engines in Settings → Engines; workers can use another engine than the assistant.

## Privacy and security

- **Data stays local.** Your chats, files, memory and vault are on your computer. What goes out is what your engine
  sends to its own provider (or nothing, with a local model), and what you approve.
- **Approvals.** Sending, posting, buying, deleting and sharing wait for your yes in the panel; a page on the canvas
  can't approve on your behalf.
- **Prompt-injection guard.** Outside content is marked as untrusted, hidden text is stripped, a worker that read it
  can only read and report, and outward actions are checked against their approval in code
  ([docs/PROMPT-INJECTION.md](docs/PROMPT-INJECTION.md)).
- **The vault.** Logins and codes are stored encrypted (AES-256-GCM); the assistant fills them in without the values
  reaching the model ([docs/VAULT-SECURITY.md](docs/VAULT-SECURITY.md)).
- **Network.** The port is on `127.0.0.1` by default; a firewall inside the container keeps the sessions off your LAN
  unless you allow it.

Found a vulnerability? Please report it privately: [SECURITY.md](SECURITY.md).

## Voice models

Settings → Voice & speech → **In this browser**. The models are downloaded once, when you choose them.

| | Recommended | Lighter | Heavier, more accurate |
|---|---|---|---|
| **Speech-to-text** (English) | **Automatic**: Moonshine base on a PC, **Fluid Speech Mini on a Mac with Apple silicon** | Moonshine tiny | Parakeet Ultra (opt-in, ~500 MB, needs a strong GPU) |
| **Speech** | Supertonic 3 (WebGPU, 31 languages) | Kitten TTS (works without a GPU) | ZONOS3-Mini |

Whisper (many languages) and Kokoro are under "More models". Each model's licence is shown next to it
([docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md)).

## The kriya-one command

```text
kriya-one open           open it in your browser
kriya-one status         is it running? its version and address (--json for scripts)
kriya-one stop / start   stop it, or start it again
kriya-one restart        stop and start it
kriya-one update         get the newest version (keeps your settings)
kriya-one logs           what it has been doing (logs -f: live)
kriya-one config         its settings: port, memory, shared folders
kriya-one services       speech and model servers it uses
kriya-one voice          where speech runs: browser, servers or off
kriya-one vocab          words to recognise: list, import FILE
kriya-one brand          the assistant's name, business and logo
kriya-one join-code      a code to join a machine with Kriya Host
kriya-one rollback       go back to the version before the last update
kriya-one uninstall      remove it (your data stays)
kriya-one menu           all of this as a menu
kriya-one panel          the control app
kriya-one help           every command, in detail (help --short: this list)
```

## Update, repair, roll back, uninstall

- **Update:** `kriya-one update`, the control app's Update button, or simply **paste the install command again**: it
  finds your Kriya One, updates it in place and keeps your settings, sign-ins and data.
- **Repair:** pasting the install command again also brings back a setup an earlier version lost (e.g. a Mac that got
  stuck on 0.4.7).
- **Roll back:** `kriya-one rollback` goes back to the container before the last update.
- **The images moved** to `ghcr.io/trueskillacademy/kriya-one` with 0.4.8. If yours came from the old address (now a
  mirror that keeps getting every release), the next update or install command moves it by itself, with nothing to
  uninstall: it says "Kriya One now comes from ghcr.io/trueskillacademy/kriya-one".
- **Uninstall:** `kriya-one uninstall` removes the container and the shortcuts; your data stays in `~/Kriya/<name>`
  (`--purge` removes it too, after asking).

## FAQ

**Is it free?** Yes, Kriya One is free and open source. The engines are yours: your Claude, ChatGPT or Google plan, an
API key, or a free local model.

**Does it work without the cloud?** With a local model and the browser voice, yes: nothing needs to leave your
computer.

**Which computer do I need?** A Mac (Apple silicon or Intel), Windows 10/11 with WSL2, or Linux, on arm64 or x86-64,
with Docker and about 4 GB of free memory. A GPU makes the browser voice faster but isn't required.

**Can I run more than one?** Yes: `--name work`, `--name home`; each has its own port, data and sign-in.

**Can I use it from my phone?** Yes, once HTTPS is on (Settings → Devices → Open Kriya from other devices, or `--https tailscale`); then add it
to your home screen.

**Is this an official Claude, ChatGPT or Gemini product?** No (see the note at the end).

## Build from source

```sh
git clone https://github.com/trueskillacademy/kriya-one && cd kriya-one
docker/build-one.sh                              # builds kriya-agent:one-base, then kriya-one:local
sh deploy/one/install.sh --image kriya-one:local # or docker run: docs/kriya-one/INSTALL-ONE.md §2
```

Development: `npm ci`, `npm test`, `npm run ci:local` (lint, Go, tests and coverage). Releases:
[docs/RELEASING.md](docs/RELEASING.md).

## Documentation

- Installing and running: [docs/kriya-one/INSTALL-ONE.md](docs/kriya-one/INSTALL-ONE.md),
  [docs/kriya-one/NETWORK.md](docs/kriya-one/NETWORK.md), [docs/kriya-one/SERVICES.md](docs/kriya-one/SERVICES.md)
- Voice in the browser: [docs/kriya-one/browser-voice.md](docs/kriya-one/browser-voice.md)
- Engines: [docs/HARNESSES.md](docs/HARNESSES.md), [docs/kriya-one/ENGINE-CLIS.md](docs/kriya-one/ENGINE-CLIS.md)
- Kriya Host: [docs/HOST.md](docs/HOST.md), [docs/KRIYA-HOST-NPX.md](docs/KRIYA-HOST-NPX.md)
- Skills and automations: [docs/SKILLS.md](docs/SKILLS.md), [docs/AUTOMATIONS.md](docs/AUTOMATIONS.md)
- Security: [docs/PROMPT-INJECTION.md](docs/PROMPT-INJECTION.md), [docs/VAULT-SECURITY.md](docs/VAULT-SECURITY.md),
  [SECURITY.md](SECURITY.md)
- Architecture: [ARCHITECTURE.md](ARCHITECTURE.md) · changes: [CHANGELOG.md](CHANGELOG.md)

## Contributing

Issues and pull requests are welcome. Commits are signed off under the Developer Certificate of Origin
(`git commit -s`); see [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Questions and
ideas: GitHub Discussions.

## Licence

Kriya One is licensed under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE).

- Bundled and installed third-party components: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
- **The container image also includes third-party programs under their own licences, e.g. FFmpeg (GPL)**, and the
  Ubuntu packages it is built on, with where their source is: [docs/LICENSES-IN-IMAGE.md](docs/LICENSES-IN-IMAGE.md).
- Models downloaded at run time: [docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md).

## Trademarks and affiliation

"Kriya", "Kriya One", "Kriya Host" and the Kriya logos are trademarks of True Skill Academy LLP and are not covered by
the code licence: see [TRADEMARKS.md](TRADEMARKS.md).

Kriya One is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI, Google
or any other model provider. Product names are used only to say what Kriya One can run; they belong to their owners.

Built by [True Skill Academy](https://trueskillacademy.com).
