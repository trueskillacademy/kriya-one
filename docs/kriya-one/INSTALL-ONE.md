# Installing Kriya One

**Your AI team, run from one desk.** Tell it what you need, the way you'd tell a colleague, or let it run on a
schedule while you're away. Kriya One hands the work to a team of AI helpers, keeps an eye on them, and brings it
back for your OK.

Kriya One is one Kriya assistant running on this computer as a user service: the chat and canvas panel, Claude Code
(on your own sign-in, or on a local model with no account at all: [below](#a-local-model-no-cloud-account)), the
tools (browser, file downloader, file search, music player…), workers, automations, approvals and memory. You open it
in the browser at **http://localhost:8810**, and its first run sets everything up.

| | |
|---|---|
| Runs on | Linux (x64, arm64), macOS (Apple silicon, Intel), Windows (x64): natively, as you, no administrator rights |
| Service | systemd `--user` unit on Linux, launchd LaunchAgent on macOS, a scheduled task on Windows |
| Ports | the panel on 8810; its canvas origin on 8910 (always the panel's port + 100) |
| App | `~/Kriya/app/<version>` (`current` points at the one in use); Windows: `%LOCALAPPDATA%\Kriya\app\<version>` (`current.txt` names it) |
| Data | `~/Kriya/<name>/`: `agent/` (the assistant), `shared/` (its shared folder), `logs/`, `kriya-one.env`; Windows: `%USERPROFILE%\Kriya\<name>` |
| Needs | Node.js 24 (downloaded and checked into `~/Kriya/engine/node` when it isn't here); the OS guard (below) |

## 1. The install script

**Linux and macOS**:

```sh
curl -fsSL https://getkriya.in/install.sh | sh
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name work --share ~/Documents:docs:ro    # with options
```

**Windows** (PowerShell 5.1 or 7; no administrator needed):

```powershell
irm https://getkriya.in/install.ps1 | iex
& ([scriptblock]::Create((irm https://getkriya.in/install.ps1))) -Name work -Share 'C:\Users\me\Documents:docs:ro'
```

The scripts come from the Kriya portal (`https://getkriya.in`: install.sh, install.ps1 and their `SHA256SUMS`).
**Download, check, run**:

```sh
curl -fsSLO https://getkriya.in/install.sh \
  && curl -fsSLO https://getkriya.in/SHA256SUMS \
  && sha256sum -c --ignore-missing SHA256SUMS && sh install.sh          # macOS: shasum -a 256 -c --ignore-missing
```
```powershell
# Windows: compare (Get-FileHash install.ps1).Hash with its line in SHA256SUMS, then: powershell -ExecutionPolicy Bypass -File install.ps1
```

What the script does:

1. Reads the release manifest, `latest.json`, from the GitHub Release (`KRIYA_UPDATE_MANIFEST_URL` points at
   another one; `--version X.Y.Z` reads that release's), and picks the archive for this computer
   (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`, `win32-x64`).
2. Downloads it over HTTPS and checks its SHA-256 against the manifest; a mismatch installs nothing.
3. Unpacks it into `~/Kriya/app/<version>` and points `~/Kriya/app/current` at it.
4. Hands over to `deploy/one/kriya-native.sh install` (Windows: `kriya-native.ps1`), which gets Node.js 24 when it
   isn't here, installs the app's dependencies, writes `~/Kriya/<name>/kriya-one.env` (mode 0600), sets up the
   service, starts it and opens the app.

| Option (sh / PowerShell) | What | Default |
|---|---|---|
| `--name` / `-Name` | the instance; several can live side by side | `assistant` (data `~/Kriya/<name>`) |
| `--port` / `-Port` | the panel's port (the canvas: port + 100) | 8810, or the first free pair after it |
| `--bind` / `-Bind` | the address it listens on | `127.0.0.1` |
| `--data` / `-Data` (or `KRIYA_DIR`) | where the data lives | `~/Kriya` (Windows: `%USERPROFILE%\Kriya`) |
| `--share PATH[:NAME][:ro]` (repeat) / `-Share` | a folder of yours the assistant may use (read-only with `:ro`) | none |
| `--https tailscale\|local\|local:HOST\|domain\|off` (sh) | other devices: [below](#open-kriya-from-other-devices-https) | off |
| `--version X.Y.Z` / `-Version` | that release instead of the newest | the newest |
| `--no-open` (sh) | don't open the app window at the end | |
| `--check` / `-Check` | only check this computer (Node.js, the OS guard) and change nothing | |
| `--uninstall [--purge]` / `-Uninstall [-Purge]` | stop and remove the service; `--purge` also the data | |

Run from a Kriya One checkout (`sh deploy/one/install.sh`), the script uses that checkout and downloads nothing;
`KRIYA_APP_ROOT=<folder>` does the same for any unpacked app. Running it again for an installed name keeps its
port, settings, sign-ins and data.

Shared folders can also be added and removed later in Settings → System → Shared folders. They refuse `/` (or a whole drive), your home folder
itself, the data folder and anything that holds it, and folders that aren't there.

- **The app**: Kriya One's web UI installs as an app (a PWA: web app manifest + service worker). Open
  `http://localhost:8810` in Chrome or Edge and click **Install** in the address bar; Safari: File → **Add to Dock**.
  Phones (Android, iPhone): open the address and **Add to Home Screen**; a phone needs Kriya One over HTTPS first
  ([below](#open-kriya-from-other-devices-https)). **Asked once in the app**: the first time the chat opens after the
  setup, a short dialog invites you to install it, with a picture of where it will appear on that device and one
  **Install the app** button where the browser can be asked (Chrome, Edge); Safari, Firefox and phones get the few
  steps for that browser. Closing it is kept per user, so it never asks again; **⋯ → Install as app** opens it any
  time.
- **More room in the installed app: hide the title bar** (recommended). Chrome and Edge show a chevron (⌃, "Hide
  title bar") in the title bar of an installed app whose manifest lists `window-controls-overlay` (Kriya One's does).
  Click it once and the header takes the title bar's place. The installed app shows a one-time tip while the title
  bar is shown. Full screen is separate: the header's full-screen button (F11, Esc leaves), and **Settings → Devices →
  This device → Open full screen**.

## 2. Running it

Kriya One runs as a user service and starts again when you log in. Day-to-day things are in Settings:

| | Where |
|---|---|
| Updates | **Settings → Updates**: checks the release manifest, downloads the new archive, checks its SHA-256, swaps it in and restarts; the previous version is kept for a rollback |
| Logs | **Settings → System → Logs** (on disk: `~/Kriya/<name>/logs/server.log`) |
| Restart | **Settings → System → Diagnostics** |
| Backup | **Settings → System → Backup** |
| Shared folders | **Settings → System → Shared folders** (add, remove, read-only or read-write) |

From a terminal, the service is managed with the script in the app folder:

```sh
sh ~/Kriya/app/current/deploy/one/kriya-native.sh status|start|stop|restart|logs [--follow] [--name NAME]
sh ~/Kriya/app/current/deploy/one/kriya-native.sh check             # Node.js, tmux, the OS guard
sh ~/Kriya/app/current/deploy/one/kriya-native.sh https on|off      # other devices (below)
sh ~/Kriya/app/current/deploy/one/kriya-native.sh funnel on|off     # webhooks through Tailscale Funnel
sh ~/Kriya/app/current/deploy/one/kriya-native.sh uninstall [--purge]
```

On Linux the service is `kriya-one-<name>.service` (`systemctl --user status kriya-one-<name>`; it stops when you log
out unless lingering is on: `loginctl enable-linger`). On macOS it is the LaunchAgent
`~/Library/LaunchAgents/in.getkriya.one.<name>.plist`. Where neither is available, the script runs it as a background
process with a PID file.

Windows: `powershell -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\Kriya\app\<version>\deploy\one\kriya-native.ps1"
status|start|stop|restart|logs|check|uninstall [-Name NAME]` (the version in use is in `app\current.txt`). The
auto-start is the scheduled task `KriyaOneNative-<name>` (a Startup-folder script where a task can't be made).

**Uninstall**: `sh install.sh --uninstall [--name NAME]` (or `kriya-native.sh uninstall`) stops Kriya One, removes
its service and its HTTPS entries, and keeps `~/Kriya/<name>`; add `--purge` to remove the data too.

## Several on one machine

Each Kriya One is **a separate person's private assistant**: its own service, data and sign-ins (`~/Kriya/<name>`),
engine, memory, password, ports, address and installed app.

```sh
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name professional --https tailscale
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name therapist --https tailscale
sh ~/Kriya/app/current/deploy/one/kriya-native.sh status --name therapist
```

- **Ports**: 8810 (canvas 8910) or, when taken, the first free pair after it; the installer prints it. `--port P`
  chooses one (P and P+100 must be free).
- **HTTPS** (`--https tailscale`): `tailscale serve` on P+10000 and P+10100 when both are free on the tailnet, else
  the first free pair from 18000. An existing `tailscale serve` entry is never changed. Uninstall removes only this
  instance's entries (recorded in `~/.config/kriya-one/<name>.serve`).
- **Kriya Host / the clicker**: a machine joins each instance with a Kriya Host of its own. The join command in that
  instance's Settings → Machines sets `KRIYA_HOST_HOME=~/.kriya-host-<name>` and `KRIYA_HOST_UNIT=kriya-host-<name>`;
  later `kriya-host` commands for it need the same two variables (docs/KRIYA-HOST-NPX.md).

The instances run as the same user account, so treat that account as able to read every instance's files.

## First run

1. **Password**: a password of 8+ characters (only a scrypt hash is kept). On the computer Kriya One runs on, that
   is all. From another device (the LAN, Tailscale, HTTPS in front) the page also asks for the setup code, which only
   the install output and the log show, so nobody else on the network can claim an instance before its owner does.
2. **Name and brand**: the assistant's name, the business name and a logo (SVG up to 512 KB, cleaned of scripts and
   outside links; or PNG, JPEG or WebP up to 2 MB). The panel, the sign-in page and the pages the assistant designs
   use them.
3. **Engine**: the agent the assistant runs on: **Claude Code** (Anthropic: Claude Pro/Max or an Anthropic Console
   account), **Codex** (OpenAI: a ChatGPT plan, or an OpenAI API key), **Antigravity** (Google, the `agy` CLI, with
   a Google account) or a **Local model** (no sign-in, no cloud account: [below](#a-local-model-no-cloud-account)),
   with its model and effort. Each signs in with its CLI's own login: Claude Code shows a link and you paste back the
   code claude.ai shows; Codex shows an OpenAI link and a one-time code (or takes an API key); Antigravity shows a
   Google link and you paste back the code Google shows. Kriya never sees the logins. You can skip the sign-in: the
   chat then says where to sign in. Picking an engine installs its CLI into `~/Kriya/cli` at the version Kriya One is
   tested with (a minute or two; it needs the internet once). See [ENGINE-CLIS.md](ENGINE-CLIS.md).
4. **Voice**: *In this browser* (the default: the speech models run in your browser on WebGPU or WASM; see
   [browser-voice.md](browser-voice.md)), *Voice servers* (a speech-to-text and a text-to-speech URL in the Kriya
   speech protocol: `POST /v1/transcribe`, `POST /v1/tts`, `GET /health`, tokens are optional) with a **Test** button
   that has the TTS say a line and the ASR hear it back, or *Off*. Below it, **Words to recognise**: names
   speech-to-text should get right.
5. **Done**: the chat opens. Later: ⋯ → **Kriya One settings** (or `/setup`) changes all of the above, and also holds
   secrets for tools (e.g. `GH_TOKEN`), the automations (Run now / Pause), the password, and what isn't in Kriya One
   yet. It opens on a page of categories with a search box; each has its own link, e.g. `/setup#settings/voice`.

## A local model (no cloud account)

Kriya One needs no Claude sign-in, or any cloud account, to start: pick **Local model** in the first-run Engine step
and type the endpoint right there:

- **Base URL**: the server's address, e.g. `http://10.0.0.20:11434` (`localhost` is this computer). Claude Code adds
  `/v1/messages` itself; a trailing `/v1` is taken off.
- **Protocol**: *Anthropic-compatible* (`POST /v1/messages`): Ollama 0.14 or later, llama.cpp's `llama-server`, vLLM,
  or a LiteLLM proxy. *OpenAI-compatible* (`/v1/chat/completions` only) can't run Claude Code by itself, and Kriya One
  has no built-in translator: most such servers (Ollama, llama-server, vLLM) serve `/v1/messages` at the same address
  too, so pick Anthropic-compatible; otherwise put a translating proxy in front, e.g. LiteLLM
  (`litellm --model openai/<model> --api_base <its URL>`), and use the proxy's address.
- **Model**: **Fetch models** lists the server's `/v1/models`; or type the name.
- **API key** (optional): sent as `x-api-key` and `Authorization: Bearer`; kept in Kriya One's own folder, never
  shown again.

**Test** makes real requests: a short message (it must answer) and one with a tool (does the model call it? a
warning if not), and shows the context length when the server says it. **Test and continue** saves it in
Settings → Models & services and puts the engine on it. Finish restarts Kriya One onto it: Claude Code then runs with
`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the key, or a dummy), `ANTHROPIC_MODEL` and
`ANTHROPIC_SMALL_FAST_MODEL` (and every model alias) pointed at it, in a Claude Code home of its own with no login, so
nothing reaches or bills a Claude plan. Workers run on the same model unless the assistant picks another engine for
a job.

What to know:

- Web search and web fetch are Anthropic server-side tools: they aren't available on a local model (the assistant's
  own browser tool still works).
- The model needs good tool calling and a context of 32k tokens or more; how well the assistant works depends on it.
- You can sign in to Claude, Codex or Antigravity later: Settings → Assistant → Engine (Kriya One restarts onto it).

## Other agents

Two or more Kriya Ones (a "Professional" and a "Personal", or one on another computer) can pass requests to each
other: ⋯ → Kriya One settings → **Other agents**. Pick the other one, **Generate** a shared secret and add this one
on the other side with the same secret. On another machine, give its URL instead (its port must be reachable from
here). Then "ask Personal to …" in the chat hands it over; the other answers in its own chat. Every message is signed
with the shared secret; anything else is refused.

## Webhooks

An automation can start when a webhook is called (ask the assistant: "when this webhook is called, …"). Settings →
Automations shows each webhook's URL, its secret (on request) and **New secret**. Callers send the secret in the
`x-kriya-token` header. By default only programs on this computer can call it (`http://localhost:8810/hooks/<id>`).
For services on the internet, pick a **Webhook address**:

- **Tailscale Funnel**: `sh ~/Kriya/app/current/deploy/one/kriya-native.sh funnel on --name <name>`. Only the
  webhook path (`/kriya-<name>/hooks`) goes public, on Funnel's port 10000 (`KRIYA_FUNNEL_PORT=443|8443` for
  another), never the panel. Needs Tailscale signed in on this computer with Funnel allowed in the tailnet's policy.
  `funnel off` undoes it.
- **My own public address**: your reverse proxy or tunnel (`https://…` only) forwards `<address>/<id>` to
  `http://127.0.0.1:8810/hooks/<id>`, and nothing else.

## Open Kriya from other devices (HTTPS)

On this computer `http://localhost:8810` is all you need: browsers treat localhost as secure, so the microphone
works. A phone or another computer needs HTTPS. In **Settings → Devices → Open Kriya from other devices**, pick a mode
and click **Turn on phone access**; it checks Tailscale, guides you through the one-time **MagicDNS** + **Enable
HTTPS** switch in Tailscale's DNS settings, and shows the HTTPS address and a QR code. From a terminal (keeps your
settings, sign-in and chats):

```sh
sh ~/Kriya/app/current/deploy/one/kriya-native.sh https on --name <name>     # the mode saved in Settings
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name <name> --https tailscale   # or choose it while installing
```

| | Address | Devices |
|---|---|---|
| **Tailscale** | `https://<machine>.<tailnet>.ts.net:18810` (`tailscale serve`, the tailnet only) | nothing to install; Tailscale on each, HTTPS certificates on for the tailnet |
| **My network, own certificate** | `https://<LAN address>:18810` (Caddy, `tls internal`) | each trusts the root once: **Trust this device…** opens `/trust`, with a QR code for phones, the certificate, its fingerprint and the steps per system |
| **My own domain** | `https://kriya.<sub>.<domain>:18810` (Caddy, Let's Encrypt by a DNS-01 challenge through Cloudflare) | nothing to install; the name must point at this computer (a private IP is fine) |

The ports are the panel's port + 10000 (its canvas: + 10100; the Trust page: + 10001). Tailscale: when either is
served for something else already, the first free pair from 18000 instead (an existing `tailscale serve` entry is
never changed). The Caddy modes need `caddy` installed on this computer (https://caddyserver.com/docs/install); it
runs from `~/Kriya/<name>/agent/.one/https` (the CA's key and the Caddyfile, which holds the Cloudflare token in the
domain mode) and logs to `~/Kriya/<name>/logs/caddy.log`. The token is checked with Cloudflare before it is saved; it
needs **Zone → DNS → Edit** for the domain. `kriya-native.sh https off` (and uninstall) removes our serve entries or
stops our Caddy.

## Security, in short

- The ports bind to `127.0.0.1`. For your phone or another computer, use **Open Kriya from other devices** (above).
- **The Kriya app on your phone**: Kriya One settings → Phone. Serve the panel and its canvas over HTTPS (above),
  tap *Pair a phone* and scan the QR code with the app. See [PHONE.md](PHONE.md).
- The password hash, the secrets and the service tokens are in `~/Kriya/<name>/agent/.one` (mode 0700). To reset the
  password, stop Kriya One, delete `~/Kriya/<name>/agent/.one/one.json` and start it again. That starts the first run
  again (password, name, voice). Secrets, the logo and the engine logins are kept.
- **The OS guard**: every engine and every command the assistant and its workers run (npm install, scripts, builds)
  runs in the native guard: Bubblewrap + seccomp on Linux, Seatbelt on macOS, a Job Object and a restricted token on
  Windows (`kriya-win-guard.exe`). The engines' sign-ins, `.one`, the agent state, the vault, keys and browser
  profiles are hidden from commands; secret environment variables are cleared; commands reach the web through Kriya's
  egress proxy, which refuses cloud metadata addresses and the LAN. Without a usable guard, sessions don't start
  (`kriya-native.sh check` prints the fix); `--unguarded` / `KRIYA_NATIVE_GUARD=unguarded` opts out explicitly.
  Details and limits: [COMMAND-JAIL.md](COMMAND-JAIL.md), Settings → Security.
- **The vault key** is kept in the OS keychain: the macOS login Keychain, Windows DPAPI, or the Linux Secret Service
  (a 0600 file where there is no session keyring, as on a headless box; Settings → Security says which). A copy of
  `~/Kriya/<name>` alone can't open the vault. `KRIYA_ONE_VAULT_KEY_FILE` points at a key file of your own instead.
- Network trade-offs: [NETWORK.md](NETWORK.md).

## Windows

`install.ps1` does what `install.sh` does, in PowerShell: it reads `latest.json`, downloads the `win32-x64` archive,
checks its SHA-256, unpacks it into `%LOCALAPPDATA%\Kriya\app\<version>` and calls `kriya-native.ps1 install`, which
gets Node.js when needed and sets up the auto-start (a scheduled task, no administrator rights). Parameters: `-Name`,
`-Port`, `-Bind`, `-Data`, `-Share` (repeatable), `-Version`, `-Check`, `-Uninstall`, `-Purge`. Commands run under
`kriya-win-guard.exe` (a Job Object and a restricted token). Under `irm | iex` there are no parameters: use the
`& ([scriptblock]::Create((irm …)))` form. HTTPS for other devices: Settings → Devices → Open Kriya from other devices.
A real-PC test plan: [WINDOWS-TEST.md](WINDOWS-TEST.md); a Mac: [MAC-TEST.md](MAC-TEST.md); Linux:
[LINUX-TEST.md](LINUX-TEST.md).
