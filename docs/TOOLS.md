# Bundled programming tools (`NAT-TOOLS1` / `NAT-TOOLS2`)

Kriya One bundles **Node.js (`node`, `npm`, `npx`)**, **Python (`python3`, `python`, `uv`)**, and **Git (`git`)**
directly inside every native installer (macOS `.dmg` arm64 & x64, Windows `.exe`, Linux AppImage & `.deb`), with
**zero first-start download** — so a user who asks "crop this PDF" works immediately without ever opening Settings.

## Presence-decides `PATH` precedence (per tool independently)

For each of the three tools (**Node.js**, **Python**, **Git**) independently, **presence decides, not version**:

- **Your computer already has the tool on `PATH`**: Kriya does **not** put its bundled copy of that tool on `PATH` and
  leaves your global binaries untouched. Developers keep their own `node`, `python3`, and `git` without shadowing.
  - On macOS, `/usr/bin/git` and `/usr/bin/python3` are Apple `xcrun` stubs when Command Line Tools are absent. Kriya
    checks `/usr/bin/xcode-select -p` and **never** counts or invokes macOS stubs (or Windows Store `WindowsApps`
    Python aliases) as an installed tool.
- **Your computer does not have that tool on `PATH`**: Kriya exposes its bundled copy from inside the app bundle
  (`Contents/Resources/node` or `runtime\node` for Node.js; `<appRoot>/vendor/progtools/` for `uv`, CPython, and
  portable Git), placed before `/usr/bin` so macOS stubs are never triggered.

### Safety guarantees

1. **Kriya's own processes always run on Kriya's bundled Node.js by absolute path** (`KRIYA_NODE_BIN` /
   `process.execPath`), so an older system `node` on `PATH` can never break Kriya itself.
2. **Never `pip install` into system/global Python**: guarded workers have `PIP_REQUIRE_VIRTUALENV=1` set in
   `server/nativeguard.ts` and are instructed to always create a virtual environment in their work folder
   (`uv venv` + `uv pip install`, or `python3 -m venv .venv`).
3. **Never `npm install -g` into the user's global prefix**: `NPM_CONFIG_CACHE` and `NPM_CONFIG_PREFIX` always point
   inside Kriya's own folder (`~/Kriya/tools/npm-cache`, `~/Kriya/tools/npm-global`, or per-worker
   `native-tmp/<id>/.cache/npm*` inside the safety fence) so `~/.npm` and your global npm prefix are untouched.

## 1. Node.js (`node`, `npm`, `npx`) — bundled in every installer

- **macOS arm64, Linux, Windows**: standalone Node.js 24 + `npm` + `npx`.
- **Intel Mac (x64, macOS 12+)**: standalone Node.js 22 LTS + `npm` + `npx`.
- Exposed on worker `PATH` only when no `node` is already on `PATH`; `NPM_CONFIG_CACHE` / `NPM_CONFIG_PREFIX` stay
  isolated inside Kriya's folder in all cases.

## 2. Python (`python3`, `python`, `uv`) — bundled in every installer

Every native installer bundles pinned, SHA-256-verified:

- **`uv` `0.13.15`** (`astral-sh/uv`, Apache-2.0 OR MIT) at `<appRoot>/vendor/progtools/uv/bin/uv` (`uv.exe` on Windows)
- **Relocatable CPython `3.13.18`** (`astral-sh/python-build-standalone` `20261215`, `install_only_stripped`, PSF-2.0) at
  `<appRoot>/vendor/progtools/python/`

When no real `python3` / `python` is found on `PATH`, Kriya exposes both `<appRoot>/vendor/progtools/uv/bin` and
`<appRoot>/vendor/progtools/python/bin` (`python\` on Windows, with a `python3.cmd` wrapper) on `PATH`. Inside the
safety fence, `<appRoot>` is mounted **read-only**, `UV_PYTHON_DOWNLOADS=never` prevents mutating the bundled runtime,
`PIP_REQUIRE_VIRTUALENV=1` blocks global pip installs, and `UV_CACHE_DIR` / `PIP_CACHE_DIR` point at each worker's
writable temp cache — so workers freely run `uv venv && uv pip install pypdf` in their work folder.

## 3. Git (`git`) — bundled in every installer (no 1 GB Apple CLT)

Every native installer bundles pinned, SHA-256-verified, unmodified **Git `2.56.1`** (GPL-2.0-only, with licence and
source links in `<appRoot>/vendor/progtools/licenses/` and `THIRD_PARTY_LICENSES.md`):

- **macOS (`arm64` & `x64`) and Linux (`arm64` & `x64`)**: `desktop/dugite-native` `v2.56.1-1` (omitting the optional
  `.NET` `git-credential-manager` and `git-lfs` helpers so Intel Mac passes `macho-check <= macOS 12.0` and installers
  stay compact), unpacked into `<appRoot>/vendor/progtools/git/` with a relocatable `$0`-based wrapper at
  `<appRoot>/vendor/progtools/git/shim/git` that sets `GIT_EXEC_PATH`, `GIT_TEMPLATE_DIR`, `GIT_CONFIG_SYSTEM`, and
  `GIT_SSL_CAINFO` (honoring `NODE_EXTRA_CA_CERTS` for corporate TLS proxies).
- **Windows (`x64`)**: official Git for Windows portable **MinGit** `v2.56.1.windows.1` unpacked into
  `<appRoot>/vendor/progtools/git/` (`git\cmd\git.exe`).

When no real user Git (Homebrew, Apple CLT via `xcode-select -p`, or system Git) is on `PATH`, Kriya places its bundled
Git directory **before `/usr/bin`** (including after macOS `path_helper` in tmux login shells) so `/usr/bin/git` stubs
on macOS are never triggered.

## 4. Bundled installer size impact (uv + CPython 3.13.18 + Git 2.56.1)

Packaged by `scripts/bundle-progtools.mjs` (from `server/progtools-pins.json`) inside `scripts/package-macos-native.sh`,
`scripts/package-linux-native.sh`, and `scripts/package-windows-native.ps1`:

| Installer Target | Unpacked `vendor/progtools` | Compressed Delta (gzip; xz/LZMA2 installers are smaller) | First-Start Download |
|---|---:|---:|---:|
| **macOS arm64** (`.dmg` / `.zip`) | 114.4 MB | +49.4 MB | **0 MB** |
| **macOS x64** (`.dmg` / `.zip`, macOS 12+) | 131 MB | +54 MB | **0 MB** |
| **Linux arm64** (AppImage / `.deb`) | 158 MB | +61 MB (~48 MB xz/zstd) | **0 MB** |
| **Linux x64** (AppImage / `.deb`) | 172.5 MB | +67.2 MB (~53 MB xz/zstd) | **0 MB** |
| **Windows x64** (`.exe` Inno Setup) | 184.9 MB | +75.8 MB (~60 MB LZMA2) | **0 MB** |

## 5. Fallback if bundled copy is missing (source checkouts)

In a plain source checkout (or if a bundled copy is missing/corrupt) on a computer without Python or Git, the on-demand
checksum-verified downloader (`programming_tools` MCP verb and **Install fallback …** buttons in Settings) remains
available as a fallback into `~/Kriya/tools/`.

## 6. Not bundled (Swift/Xcode, Java, C/C++ compilers)

Large platform toolchains are not bundled by Kriya. The ones that are installed are named with their version in the card and
in the line the assistant and the workers read. On a Mac, Swift counts as installed when it is in the folder
`xcode-select -p` names: in `Toolchains/XcodeDefault.xctoolchain/usr/bin` (Xcode) or `usr/bin` (Command Line Tools).

- **Swift / Xcode**: [Apple Developer (Xcode)](https://developer.apple.com/xcode/) / [swift.org](https://www.swift.org/install/)
- **Java (JDK)**: [Adoptium (Eclipse Temurin)](https://adoptium.net/)
- **C / C++ compilers**: Apple Command Line Tools (macOS), [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (Windows), or your Linux package manager (`build-essential`).

## 7. Awareness in Setup, Settings, and prompts

- **Setup** shows a compact ready-by-default summary for Node.js, Python, and Git (`system` or `bundled`).
- **Settings → System & diagnostics → Programming tools** (`#settings/system/tools`) shows per tool
  **Using your system's X (path, version)** or **Using Kriya's bundled X (path, version)**, plus the presence-decides
  PATH rules and cache folders.
- **Master and worker prompts** include one concise `PATH tools: …` line stating what is on `PATH` and reminding
  workers to use a local venv (`uv venv` / `python3 -m venv`) and local `npm install` in their work folder.
