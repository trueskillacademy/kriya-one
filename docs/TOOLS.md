# Programming tools on non-developer laptops (`NAT-TOOLS1`)

Kriya One works out of the box on laptops that do not have Homebrew, Xcode, Python, or Git installed, while respecting
any newer tools you already maintain yourself. Everything Kriya installs lives in user space inside Kriya's own data
folder (`~/Kriya`, `%USERPROFILE%\Kriya`, or `$KRIYA_DIR`), runs inside the OS safety fence, and can be removed from
**Settings → System & diagnostics → Programming tools**.

## 1. Node.js (`node`, `npm`, `npx`) — bundled, zero download

Kriya One already ships a standalone Node.js runtime (Node 24, or Node 22 on Intel macOS) with `npm` and `npx`. At
startup (`server/progtools.ts`, `activateProgTools`), Kriya exposes it on the `PATH` of the assistant, every local
worker, and local host workers — inside the safety fence as well.

### Node.js `PATH` precedence rule

When Kriya builds `PATH`, it checks whether you already have a `node` executable on `PATH` outside Kriya's bundled
folder and compares semantic versions:

- **Your `node` is newer or the same version** (`user >= bundled`): Kriya places its bundled Node directory **after**
  your existing `PATH` entries so your own `node`, `npm`, and `npx` are never shadowed.
- **You have no `node` on `PATH` (or only an older version)**: Kriya places its bundled Node directory **before**
  system directories so `node`, `npm`, and `npx` immediately provide Node 24 (or 22 on Intel macOS), including built-ins
  such as `node:sqlite`.

### Isolated npm cache and global prefix

Kriya never writes to your `~/.npm` or system directories:

- Default session environment:
  - `NPM_CONFIG_CACHE` / `npm_config_cache` → `~/Kriya/tools/npm-cache`
  - `NPM_CONFIG_PREFIX` / `npm_config_prefix` → `~/Kriya/tools/npm-global` (with `bin/` on `PATH` on POSIX, root on Windows)
  - `NPM_CONFIG_UPDATE_NOTIFIER=false`
- Inside the safety fence (`server/nativeguard.ts`):
  - `~/Kriya/bin` and `~/Kriya/tools` are mounted **read-only** so guarded workers can run Kriya-managed binaries but
    cannot modify them.
  - Each guarded worker gets its own writable `npm_config_cache`, `NPM_CONFIG_CACHE`, `npm_config_prefix`,
    `NPM_CONFIG_PREFIX`, and `UV_CACHE_DIR` under its per-worker `native-tmp/<id>/.cache` folder inside Kriya's folder.

## 2. Python on demand via `uv` (~40 MB, checksum-verified)

Python is not bundled into the Kriya One installer. When the assistant or a worker first needs Python on a machine
without one, it calls the `programming_tools({ action: "offer", tool: "python" })` MCP verb and offers:

> "This needs Python, install it? ~40 MB"

Clicking **Install Python (~40 MB)** in **Settings → System & diagnostics → Programming tools** (no approval card
needed; live progress via NAT-PROG1 in the top bar and Settings):

1. Downloads the pinned official `astral-sh/uv` (MIT) release archive for your OS and CPU (`linux`/`darwin`/`win32` ×
   `x64`/`arm64`).
2. Verifies the archive's SHA-256 against **both** the checksum compiled into Kriya (`UV_SHA256`) and the release's
   `.sha256` sidecar. Any mismatch aborts with nothing written.
3. Unpacks only the `uv` (`uv.exe`) binary in Node (no external `tar`/`unzip`) atomically into `~/Kriya/bin`.
4. Runs `uv python install --install-dir ~/Kriya/tools/python` to install the latest stable standalone CPython.
5. Writes `python3` and `python` shims into `~/Kriya/bin` and puts `uv`, `python3`, and `python` on `PATH`.
6. Projects create isolated virtual environments with `uv venv` and install packages with `uv pip`.

To remove Kriya's Python, click **Remove** in **Settings → System & diagnostics → Programming tools** (`DELETE
/api/one/tools/python`). Kriya only removes its own managed copy and never touches a system or Homebrew Python.

## 3. Git (macOS Command Line Tools & Windows portable MinGit)

- **macOS**: `/usr/bin/git` exists as an xcrun stub on a fresh Mac; running it pops up Apple's Command Line Tools
  dialog (~1 GB). Kriya checks `/opt/homebrew/bin/git`, `/usr/local/bin/git`, and `/usr/bin/xcode-select -p` instead,
  **never** running `/usr/bin/git` (or `/usr/bin/python3`, `/usr/bin/swift`, `/usr/bin/clang`) when Command Line Tools
  are absent. Kriya offers Apple's Command Line Tools **once** with a clear explanation, and only invokes
  `xcode-select --install` when you explicitly click **Install Apple Command Line Tools**.
- **Windows**: When Git is missing, Kriya offers checksum-verified portable **MinGit** (~35 MB, `x64` and `arm64`)
  unpacked in Node (with path-traversal checks) into `%USERPROFILE%\Kriya\tools\mingit`, with `mingit\cmd` added to
  `PATH`. Removable anytime from Settings (`DELETE /api/one/tools/git`).
- **Linux**: Uses the system `git` on `PATH`; if missing, instructs you to install it via your package manager.

## 4. Not bundled (Swift/Xcode, Java, C/C++ compilers)

Large platform toolchains are not bundled by Kriya:

- **Swift / Xcode**: [Apple Developer (Xcode)](https://developer.apple.com/xcode/) / [swift.org](https://www.swift.org/install/)
- **Java (JDK)**: [Adoptium (Eclipse Temurin)](https://adoptium.net/)
- **C / C++ compilers**: Apple Command Line Tools (macOS), [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (Windows), or your Linux package manager (`build-essential`).

If already installed on your machine, Kriya detects them safely (without triggering macOS stubs). Otherwise, the
assistant tells you plainly and links the official installer.

## 5. Awareness in Setup, Settings, and prompts

- **Setup** displays a compact summary of detected programming tools (and a one-time macOS Git note if applicable).
- **Settings → System & diagnostics → Programming tools** (`#settings/system/tools`) lists each tool's name, version,
  origin, install button (with live NAT-PROG1 progress), and **Remove** button for Kriya-managed installs.
- **Master and worker prompts** include one concise `PATH tools: …` line so the assistant and workers know what is
  actually on `PATH` and do not blindly invoke `python3` or `/usr/bin/git` on a fresh laptop. Installing or removing a
  tool automatically updates the running assistant's instructions.
