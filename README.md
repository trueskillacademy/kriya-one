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
[![Version 0.5.9](https://img.shields.io/badge/version-0.5.9-informational)](CHANGELOG.md)

by [True Skill Academy](https://trueskillacademy.com)

(Kriya, क्रिया, means "action".)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/kriya-one-positioning-dark.svg">
    <img src="docs/img/kriya-one-positioning-light.svg" width="484" alt="Where Kriya One fits: a chart with 'runs on your own computer' up and 'runs in a company's cloud' down, 'chats or writes code' left and 'does real tasks for you' right. Kriya One sits at the top right: local, open source, acts for you.">
  </picture>
</p>

<!-- whats-new: written by scripts/release-notes.mjs --readme --write from docs/WHATS-NEW.md -->
## What's new in 0.5.9

- **Meeting Coach: cards you decide**: three or four cards show what to ask next, terms explained, what to be careful about, or anything you describe. A card can use your context pack, a file or a folder, or ask Kriya. Meetings can use their own AI model (Claude Code, Codex or a local model), and names you hide are hidden in your files too.
- **Meeting Coach: hide from screen sharing**: in the desktop app Kriya asks the system to keep the coach window out of what you share. Windows leaves it out. On macOS 15 and later others may still see it when you share the whole screen: check with a test call, or share only one window or a browser tab. Not possible on Linux.
- **A tiny voice, built in**: Paradee's Heart speaks English at once, offline, on any computer. Nine more small voices download when you choose them. Your default voice does not change.
- **Changing the voice doesn't interrupt you**: a new voice model downloads first while the one before keeps working, and switching or restarting the voice engine no longer breaks what you are saying.
- **3D Studio**: say "design me a cable clip for a 22 mm desk edge" and get a 3D model on the canvas with size sliders, physics, estimated loads, build steps, and STL, STEP and 3MF files to download.
- **Companion (Beta)**: a small window that listens while it is open and works on your computer. It is in the ⋯ menu and in the tray or menu bar. Say what you want, add to it while it works, or say stop; it answers in short text. To let it use your apps, press Set it up once. It asks before it sends, pays or deletes, and never types passwords. You can switch it off in Settings → Devices → Machines.
- **OS view (Experimental)**: Kriya as a desktop with your apps, widgets and wallpapers, and as a home screen on the phone. Kriya works in the open app while you watch; one Undo takes back a whole request. New installations choose it at the end of setup. If you have Kriya already, you stay in Classic and can turn it on in Settings → Devices → Machines. Switch at any time: your work and your conversation are the same in both.

Every version: **[getkriya.in/releases](https://getkriya.in/releases/)** <!-- website -->

On GitHub: [the 0.5.9 release](https://github.com/trueskillacademy/kriya-one/releases/tag/v0.5.9) · [all releases](https://github.com/trueskillacademy/kriya-one/releases) · every detail in [CHANGELOG.md](CHANGELOG.md).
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
- **It runs on your own computer**, natively on macOS, Linux or Windows, with your data in a folder you choose. Free and open source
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

Kriya One runs straight on your computer as a user service: no administrator password, nothing else to install
first (it fetches Node.js when your computer doesn't have it). About 4 GB of free memory is enough.

| Your computer | Paste this into a terminal |
|---|---|
| **macOS** or **Linux** | `curl -fsSL https://getkriya.in/install.sh \| sh` |
| **Windows** (PowerShell) | `irm https://getkriya.in/install.ps1 \| iex` |

The installer downloads the release, checks its SHA-256, starts Kriya One and opens **http://localhost:8810/setup**.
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

- **Native, one service.** Kriya One is a Node.js server running on your computer as a user service (systemd on
  Linux, launchd on macOS, a scheduled task on Windows). Its data is plain files in `~/Kriya/<name>/`: `agent` (the
  assistant, its settings and memory), `shared` (files you share with it) and `logs`.
- **The engines run unmodified, in the OS guard.** Kriya One installs Claude Code, Codex and the Antigravity CLI from
  their publishers the first time you pick them, into its own folder
  ([docs/kriya-one/ENGINE-CLIS.md](docs/kriya-one/ENGINE-CLIS.md)). The engines and every command they run are held by
  the native guard (Bubblewrap on Linux, Seatbelt on macOS, a restricted token on Windows). A local model is any server that speaks the
  Anthropic Messages API (Ollama 0.14 or newer, llama.cpp's `llama-server`, vLLM, a LiteLLM proxy).
- **The browser is the front end.** The panel (chat, canvas, Settings, Help) is served on `localhost`; installed as an app it opens in its own window. Phones and other devices need HTTPS first (Tailscale or
  your own domain: [docs/kriya-one/NETWORK.md](docs/kriya-one/NETWORK.md)).
- **Kriya Host** (`kriya-host`, a small Go program) joins your other computers: it connects out to Kriya One, so no
  port has to be opened on them ([docs/HOST.md](docs/HOST.md)).
- **The voice** runs in the browser with ONNX Runtime Web; the models are downloaded from Hugging Face at pinned
  versions the first time you choose them and kept by Kriya One
  ([docs/kriya-one/browser-voice.md](docs/kriya-one/browser-voice.md)).
- **Telegram** (optional): your own bot from @BotFather, paired with your one chat, brings the same conversation to
  Telegram; it polls Telegram, so no port is opened ([docs/kriya-one/TELEGRAM.md](docs/kriya-one/TELEGRAM.md)).

More: [ARCHITECTURE.md](ARCHITECTURE.md).

## Engines and sign-in

| Engine | Sign-in | Installed |
|---|---|---|
| **Claude Code** | your Claude account (Pro/Max) or an Anthropic API key, with Claude Code's own `/login` | on first use, from npm, at the version Kriya One is tested with |
| **OpenAI Codex** | your ChatGPT account or an OpenAI API key, with `codex login` | on first use, from npm (Apache-2.0) |
| **Google Antigravity** | your Google account, with the Antigravity CLI's own sign-in | on first use, from Google's download, checksum-checked |
| **A local model** | none: the address of your server, in setup's Engine step | nothing to install |

Kriya One never sees your engine password: each engine keeps its sign-in in its own files, hidden from the commands it runs. You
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
- **Network.** The port is on `127.0.0.1` by default; the commands the assistant runs reach the web through Kriya's
  egress proxy, which keeps them off your LAN and cloud metadata addresses unless you allow it.

Found a vulnerability? Please report it privately: [SECURITY.md](SECURITY.md).

## Voice models

Settings → Voice & speech → **In this browser**. The models are downloaded once, when you choose them.

| | Recommended | Lighter | Heavier, more accurate |
|---|---|---|---|
| **Speech-to-text** (English) | **Automatic**: Moonshine base on a PC, **Fluid Speech Mini on a Mac with Apple silicon** | Moonshine tiny | Parakeet Ultra (opt-in, ~500 MB, needs a strong GPU) |
| **Speech** | Supertonic 3 (WebGPU, 31 languages) | Kitten TTS (works without a GPU) | ZONOS3-Mini |

Whisper (many languages) and Kokoro are under "More models". Each model's licence is shown next to it
([docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md)).

## Running it

Day to day, everything is in Settings: **Updates** (download, check, swap, with the previous version kept for a
rollback), **System → Logs**, **System → Diagnostics** (restart), **System → Backup** and **Shared folders**. From a
terminal, the service script in the app folder:

```text
sh ~/Kriya/app/current/deploy/one/kriya-native.sh status      is it running? its version and address
sh ~/Kriya/app/current/deploy/one/kriya-native.sh stop|start  stop it, or start it again
sh ~/Kriya/app/current/deploy/one/kriya-native.sh restart     stop and start it
sh ~/Kriya/app/current/deploy/one/kriya-native.sh logs        what it has been doing (--follow: live)
sh ~/Kriya/app/current/deploy/one/kriya-native.sh https on    open it from your phone (Tailscale or Caddy)
```

Windows: `kriya-native.ps1` with the same commands, in `%LOCALAPPDATA%\Kriya\app\<version>\deploy\one\`.

**Uninstall:** `sh install.sh --uninstall` (Windows: `install.ps1 -Uninstall`) removes the service; your data stays in
`~/Kriya/<name>` (`--purge` / `-Purge` removes it too).

## FAQ

**Is it free?** Yes, Kriya One is free and open source. The engines are yours: your Claude, ChatGPT or Google plan, an
API key, or a free local model.

**Does it work without the cloud?** With a local model and the browser voice, yes: nothing needs to leave your
computer.

**Which computer do I need?** A Mac with Apple silicon (macOS 13.5 or newer) or Intel (macOS 12 or newer), Windows 10/11 (x64), or Linux (arm64 or x86-64), with
about 4 GB of free memory. A GPU makes the browser voice faster but isn't required.

**Can I run more than one?** Yes: `--name work`, `--name home`; each has its own port, data and sign-in.

**Can I use it from my phone?** Yes, once HTTPS is on (Settings → Devices → Open Kriya from other devices, or `--https tailscale`); then add it
to your home screen.

**Is this an official Claude, ChatGPT or Gemini product?** No (see the note at the end).

## Build from source

```sh
git clone https://github.com/trueskillacademy/kriya-one && cd kriya-one
sh deploy/one/install.sh --name dev               # installs this checkout as a native service (nothing downloaded)
```

Development: `npm ci`, `npm test`, `npm run ci:local` (lint, Go, tests and coverage). Releases:
[docs/RELEASING.md](docs/RELEASING.md).

End to end, on a real install: `node scripts/e2e-browser-walkthrough.mjs --instance ~/Kriya/assistant` has the
assistant open a web page and click a link with each signed-in engine (Claude Code, Codex, Antigravity) and says PASS,
FAIL or SKIP per engine; `--list` shows the plan without changing anything. It clears the assistant's conversation, so
run it on a throwaway install. Every release runs it on a Mac, a Windows PC and a Linux computer
([docs/RELEASING.md](docs/RELEASING.md), "The browser walkthrough").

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
- Models downloaded at run time: [docs/MODEL-LICENSES.md](docs/MODEL-LICENSES.md).

## Trademarks and affiliation

"Kriya", "Kriya One", "Kriya Host" and the Kriya logos are trademarks of True Skill Academy LLP and are not covered by
the code licence: see [TRADEMARKS.md](TRADEMARKS.md).

Kriya One is an independent project. It is not affiliated with, endorsed by or sponsored by Anthropic, OpenAI, Google
or any other model provider. Product names are used only to say what Kriya One can run; they belong to their owners.

Built by [True Skill Academy](https://trueskillacademy.com).
