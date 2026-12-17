# Programming tools by default (`NAT-TOOLS1` / `NAT-TOOLS2`)

Kriya One makes **Node.js (`node`, `npm`, `npx`)**, **Python (`python3`, `python`, `uv`)**, and **Git (`git`)** all
available by default on every native install (macOS, Windows, and Linux), so a user who asks "crop this PDF" never has
to visit Settings first. Everything Kriya installs lives in user space inside Kriya's own data folder (`~/Kriya`,
`%USERPROFILE%\Kriya`, or `$KRIYA_DIR`), runs inside the OS safety fence, respects any tools you already maintain
yourself, and can be removed anytime from **Settings → System & diagnostics → Programming tools**.

Because Python and portable Git are downloaded automatically in the background on first start rather than packed into
the desktop installer, **installer sizes do not increase (0 MB change)**, and computers that already have Git skip the
Git download completely.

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
    `NPM_CONFIG_PREFIX`, and `UV_CACHE_DIR` under its per-worker `native-tmp/<id>/.cache` folder inside Kriya's folder,
    so `npm init -y && npm install pdf-lib` works inside a worker's work folder without writing to `~/.npm`.

## 2. Python via `uv` — installed automatically on first start (~40 MB, checksum-verified)

On native first start (`server/progtools.ts`, `startDefaultProgToolsAutoInstall`), Kriya automatically installs Python
in the background with live progress (`NAT-PROG1` in the top bar, Setup, and Settings) and zero prompts:

1. Downloads the pinned official `astral-sh/uv` (`0.13.15`, Apache-2.0 / MIT) release archive for your OS and CPU
   (`linux`/`darwin`/`win32` × `x64`/`arm64`, ~14–17 MB).
2. Verifies the archive's SHA-256 against **both** the checksum compiled into Kriya (`UV_SHA256`) and the release's
   `.sha256` sidecar. Any mismatch aborts with nothing written.
3. Unpacks only the `uv` (`uv.exe`) binary in Node (no external `tar`/`unzip`) atomically into `~/Kriya/bin`.
4. Runs `uv python install --install-dir ~/Kriya/tools/python` to install the latest stable standalone CPython (~25 MB
   compressed, ~40 MB total with `uv`).
5. Writes `python3` and `python` shims into `~/Kriya/bin` and puts `uv`, `python3`, and `python` on `PATH`.
6. Inside the safety fence, `UV_PYTHON_INSTALL_DIR` points at the read-only `~/Kriya/tools/python`, `UV_PYTHON_DOWNLOADS=never`
   prevents workers from mutating it, and `UV_CACHE_DIR` points at each worker's writable temp cache — so workers can
   freely run `uv venv && uv pip install pypdf` in their work folder.

### Offline fallback, opt-out, and removal

- **Offline first start**: a failed download never blocks startup or Setup. Kriya retries automatically in the
  background (exponential backoff) and keeps the `programming_tools({ action: "offer", tool: "python" })` fallback and
  **Retry / Install** button in **Settings → System & diagnostics → Programming tools**.
- **Remove anytime**: click **Remove** in Settings (`DELETE /api/one/tools/python`). Kriya deletes only its own copy,
  remembers that you removed it (so it does not re-download on next restart), and never touches any system or Homebrew
  Python.
- **Disable auto-install**: set `KRIYA_PROGTOOLS_AUTO=0`.

## 3. Git — available by default on all OSes (no 1 GB Apple CLT)

Kriya prefers any real Git already installed on your computer and never shadows it:

- **User Git precedence**: if you already have Git from Homebrew (`/opt/homebrew/bin/git`, `/usr/local/bin/git`),
  Apple Command Line Tools (checked safely via `/usr/bin/xcode-select -p`), Linux system `git`, or Git for Windows,
  Kriya uses yours first and skips downloading its own copy.
- **macOS stub safety**: `/usr/bin/git` exists as an Apple `xcrun` stub on a fresh Mac; running it pops up Apple's
  ~1 GB Command Line Tools dialog. Kriya **never** invokes `/usr/bin/git` (or `/usr/bin/python3`, `/usr/bin/swift`,
  `/usr/bin/clang`) when Command Line Tools are absent. When Kriya installs its portable Git, its shim directory
  (`~/Kriya/tools/git/shim`) is placed before `/usr/bin` on `PATH` (including after login profile `path_helper` in tmux)
  so `git` always runs Kriya's portable Git instead of Apple's stub.
- **Automatic portable Git when absent**:
  - **macOS (`arm64` & `x64`) and Linux (`arm64` & `x64`)**: downloads the pinned, unmodified
    [`desktop/dugite-native`](https://github.com/desktop/dugite-native) `v2.56.1-1` (Git `2.56.1`) tarball, verifies
    its SHA-256 against **both** the compiled `DUGITE_SHA256` pin and the `.sha256` sidecar, unpacks in Node with full
    path-traversal and symlink-escape validation into `~/Kriya/tools/git`, writes the relocatable shim at
    `~/Kriya/tools/git/shim/git` (`GIT_EXEC_PATH`, `GIT_TEMPLATE_DIR`, `GIT_CONFIG_SYSTEM`, `GIT_SSL_CAINFO`), and
    writes `SOURCE.txt` with GPL-2.0-only licence and source links beside it.
  - **Windows (`x64` & `arm64`)**: downloads the pinned official Git for Windows portable **MinGit**
    (`v2.56.1.windows.1`), verifies its SHA-256 (`MINGIT_SHA256`), unpacks in Node with zip-slip validation into
    `%USERPROFILE%\Kriya\tools\mingit`, writes `SOURCE.txt`, and puts `mingit\cmd` on `PATH`.
- **Removable anytime**: click **Remove** in Settings (`DELETE /api/one/tools/git`) on macOS, Linux, or Windows.
  Removing Kriya's copy never touches a system/Homebrew Git and prevents auto-reinstall on restart.

### First-run download sizes (installer size change: 0 MB)

| Platform / CPU | Python (`uv` + standalone CPython) | Portable Git (only when no user Git is present) |
|---|---|---|
| macOS arm64 | ~40 MB (`uv` 14.3 MB + CPython ~25 MB) | 60.6 MB (`dugite-native` `v2.56.1-1`, includes Git LFS & GCM) |
| macOS x64 | ~43 MB (`uv` 17.2 MB + CPython ~25 MB) | 64.4 MB (`dugite-native` `v2.56.1-1`, includes Git LFS & GCM) |
| Linux arm64 | ~41 MB (`uv` 15.9 MB + CPython ~25 MB) | 24.1 MB (`dugite-native` `v2.56.1-1`; 0 MB when system `git` exists) |
| Linux x64 | ~42 MB (`uv` 16.9 MB + CPython ~25 MB) | 64.4 MB (`dugite-native` `v2.56.1-1`; 0 MB when system `git` exists) |
| Windows x64 | ~41 MB (`uv` 15.3 MB + CPython ~25 MB) | 38.0 MB (`MinGit` `v2.56.1.windows.1`; 0 MB when system Git exists) |
| Windows arm64 | ~41 MB (`uv` 15.4 MB + CPython ~25 MB) | 36.2 MB (`MinGit` `v2.56.1.windows.1`; 0 MB when system Git exists) |

## 4. Not bundled (Swift/Xcode, Java, C/C++ compilers)

Large platform toolchains are not bundled by Kriya:

- **Swift / Xcode**: [Apple Developer (Xcode)](https://developer.apple.com/xcode/) / [swift.org](https://www.swift.org/install/)
- **Java (JDK)**: [Adoptium (Eclipse Temurin)](https://adoptium.net/)
- **C / C++ compilers**: Apple Command Line Tools (macOS), [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (Windows), or your Linux package manager (`build-essential`).

If already installed on your machine, Kriya detects them safely (without triggering macOS stubs). Otherwise, the
assistant tells you plainly and links the official installer.

## 5. Awareness in Setup, Settings, and prompts

- **Setup** displays a compact summary of the default programming tools (including live download progress if Python or
  portable Git is still downloading in the background).
- **Settings → System & diagnostics → Programming tools** (`#settings/system/tools`) lists each tool's name, version,
  origin, PATH precedence rules, live NAT-PROG1 progress, Retry/Install button (if offline or removed), and **Remove**
  button for Kriya-managed installs.
- **Master and worker prompts** include one concise `PATH tools: …` line so the assistant and workers know what is
  ready on `PATH`, what is still installing in the background, and what is missing. Completing an automatic install or
  removing a tool automatically updates the running assistant's instructions (`server/promptsetup.ts`).
