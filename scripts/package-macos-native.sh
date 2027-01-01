#!/usr/bin/env bash
# D13 Phase 2 · Unsigned macOS Kriya One.app & .dmg Packager (Zero Docker / Zero Colima)
# Builds an unsigned `Kriya One.app`: the Kriya One desktop shell (NAT-SHELL1: a pinned, SHA-256-verified prebuilt
# Electron release from github.com/electron/electron, MIT) around the Kriya Native runtime. Bundle layout:
#   Contents/MacOS/KriyaOne               the Electron executable (renamed)
#   Contents/Frameworks/                  Electron's frameworks and helper apps (unchanged)
#   Contents/Resources/app/               the desktop shell (desktop/: main.mjs, preload.cjs, splash.html, icons/)
#   Contents/Resources/kriya/             the Kriya One server (server/, web/, ... + node_modules)
#   Contents/Resources/node/              standalone Node.js 24 + npm/npx (SHA-256-verified) for the server and workers
#   Contents/Resources/kriya-launcher     starts Kriya (launchd LaunchAgent install/kickstart); the shell runs it
#   Contents/Resources/kriya.icns         the app icon
#   - On macOS (Darwin): ad-hoc re-signs the bundle (codesign --sign -) and builds `Kriya-One-<version>-<arch>-unsigned.dmg`
#     with an `/Applications` symlink via a headless hdiutil (-nobrowse: nothing opens in Finder).
#   - --arch x64 (NAT-MACX64, Intel Macs down to macOS 12 Monterey): Electron 43 and Node.js 22 LTS, the last of each
#     built for macOS 12 (Electron 44+ needs 13.0, Node.js 24 13.5); LSMinimumSystemVersion 12.0; scripts/macho-check.mjs
#     then checks every Mach-O in the bundle is x86_64 and built for macOS <= 12.0. arm64 keeps Electron 45 + Node.js 24.
#   - SHA256SUMS in --out lists the archives this run wrote (.dmg/.zip on macOS, .app.tar.gz elsewhere).
#   - On Linux: builds & verifies `Kriya One.app` + `Kriya-One-<version>-<arch>-unsigned.app.tar.gz` and prints the exact
#     1-line `hdiutil create` command to produce the DMG on macOS.
#
# Usage:
#   bash scripts/package-macos-native.sh [--out DIR] [--version VER] [--arch arm64|x64] [--node-version 24.24.0]
#        [--electron-version 45.7.0 (x64: 43.9.2)] [--no-electron] [--no-node-bundle] [--no-node-modules] [--no-tar] [--no-dmg]
#        [--flavor release|lab]
#
# Flavours (NAT-SEC2 / NAT-TEST1, REPORT nat-sim-vs-real-gaps §6): the same code either way.
#   release (default)  Kriya One.app, in.getkriya.one; Electron fuses RunAsNode, EnableNodeOptionsEnvironmentVariable
#                      and EnableNodeCliInspectArguments OFF (scripts/electron-fuses.mjs); the shell refuses
#                      --remote-debugging-port (desktop/flavor.mjs). Then scripts/release-no-test-hooks.mjs checks it.
#   lab                Kriya One Lab.app, in.getkriya.one.lab, side by side with a person's real Kriya One: its own data
#                      folder (~/KriyaLab), instance (lab: LaunchAgent in.getkriya.one.lab, tmux kriya-one-lab), port 8830,
#                      Electron userData and Keychain items; Resources/app/lab-flavor.json, the control sidecar in
#                      Resources/kriya/lab/sidecar/ (test/real-env/sidecar/), CDP on 127.0.0.1 (--inspect fuse on).
#                      Never a runtime switch: KRIYA_BUILD_FLAVOR=lab is the same as --flavor lab.
set -euo pipefail

SELF_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
REPO=$(CDPATH='' cd -- "$SELF_DIR/.." && pwd -P)
DEFAULT_NODE_VERSION="24.24.0"
# Electron pin: the official release's SHASUMS256.txt lines for these zips (checked again against SHASUMS256.txt).
DEFAULT_ELECTRON_VERSION="45.7.0"
ELECTRON_SHA256_DARWIN_ARM64="6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3"
ELECTRON_SHA256_DARWIN_X64="1c1610dd4f2176690ad8b89a4db62f1beef155c05db372bd5c5c4493f5bc3091"
# NAT-MACMIN1: the Apple-chip app's bundled Node.js 24 needs macOS 13.5 (Node 24's own minimum); 13.0 let macOS open an
# app whose server could not start. deploy/one/install-app.sh and docs/install.md say the same. KRIYA_MIN_MACOS overrides
# the per-arch minimum (Info.plist LSMinimumSystemVersion); the Intel build keeps 12.0 (X64_MIN_MACOS).
DEFAULT_MIN_MACOS="13.5"
# NAT-MACX64: the Intel build runs on macOS 12 (Monterey): the last Electron and Node.js LTS built for it (LC_BUILD_VERSION
# minos 12.0 and 11.0; Electron 44+ is 13.0, Node.js 24 is 13.5). The server runs on Node.js >= 22.6 (scripts/native-start.mjs).
X64_NODE_VERSION="22.24.0"
X64_ELECTRON_VERSION="43.9.2"
X64_MIN_MACOS="12.0"

# The Electron pins by version and arch (the x64 build's Electron 43 as well).
electron_pin() {
  case "$1-$2" in
    "$DEFAULT_ELECTRON_VERSION-arm64") echo "$ELECTRON_SHA256_DARWIN_ARM64" ;;
    "$DEFAULT_ELECTRON_VERSION-x64") echo "$ELECTRON_SHA256_DARWIN_X64" ;;
    43.9.2-x64) echo 14d55f2240fef60bb4afbd5570e86ae4a1c476c15e099b0fd981384fd6047a30 ;;
    43.9.2-arm64) echo b77db9739fff6922052219adc7a70fe892afaeb0f277a4249fd441434299a372 ;;
  esac
}
# Node.js pins (NAT-MACX64): nodejs.org's SHASUMS256.txt lines, checked again against SHASUMS256.txt.
node_pin() {
  case "$1-$2" in
    22.24.0-x64) echo c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741 ;;
  esac
}

say() { printf '\033[1m%s\033[0m\n' "$*"; }
note() { printf '%s\n' "$*"; }
die() { printf 'package-macos-native: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Build an unsigned macOS Kriya One.app bundle (and .dmg on macOS).
Usage: bash scripts/package-macos-native.sh [options]

Options:
  --out DIR           Output directory (default: dist/macos-native)
  --version VER       Override version string (default: contents of VERSION)
  --arch ARCH         Target architecture label: arm64 (default) or x64 (Intel, macOS 12+)
  --node-version VER  Standalone Node.js LTS version to bundle (default: 24.24.0; x64: 22.24.0, SHA-256 pinned)
  --electron-version VER  Electron release for the desktop shell (default: 45.7.0; x64: 43.9.2; SHA-256 pinned)
  --no-electron       Omit the Electron shell (fast test builds: Contents/MacOS/KriyaOne runs kriya-launcher and
                      opens Kriya in a browser window instead)
  --no-node-bundle    Omit standalone Node.js binary from Contents/Resources/node (fast test builds)
  --no-node-modules   Omit node_modules from Contents/Resources/kriya (fast test builds)
  --no-tar            Skip writing Kriya-One-<ver>-<arch>-unsigned.app.tar.gz
  --no-dmg            Skip writing .dmg even when running on macOS
  --no-package-check  Skip NAT-PKG1's check of the bundle (scripts/package-check.mjs --boot: on by default when
                      node_modules are bundled)
  --flavor F          release (default) or lab: Kriya One Lab, side by side with Kriya One (see the header)
  --no-tmux           Leave out the bundled tmux (Contents/Resources/kriya/vendor/tmux: NAT-NOTMUX1, built from pinned
                      sources by scripts/build-tmux.sh on this Mac, for its own architecture; MACOSX_DEPLOYMENT_TARGET
                      13.0 for arm64, 12.0 for x64). A bundle packaged on Linux never has it (test builds).
  --no-progtools      Leave out bundled uv, Python and portable Git (Contents/Resources/kriya/vendor/progtools: NAT-TOOLS2;
                      also skipped when --no-electron or --no-node-bundle is set for fast offline test builds unless --progtools is passed)
  --progtools         Force bundling uv, Python and portable Git even when --no-electron or --no-node-bundle is passed
  -h, --help          Show this help
EOF
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print tolower($1)}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print tolower($NF)}'
  else
    die "need sha256sum, shasum, or openssl to verify SHA-256"
  fi
}

download_url() {
  local url="$1"
  local dest="$2"
  case "$url" in
    file://*)
      cp "${url#file://}" "$dest"
      ;;
    *)
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$url" -o "$dest"
      elif command -v wget >/dev/null 2>&1; then
        wget -qO "$dest" "$url"
      else
        die "need curl or wget to download $url"
      fi
      ;;
  esac
}

bundle_node() {
  local dest_node_dir="$1"
  local cache_dir="$2"
  local ver="${NODE_VERSION#v}"
  local dist_url="${KRIYA_NODE_DIST_URL:-https://nodejs.org/dist}"
  local base_url="${dist_url%/}/v${ver}"
  local tgz_name="node-v${ver}-darwin-${ARCH}.tar.gz"
  local tgz_path="$cache_dir/$tgz_name"
  local sums_path="$cache_dir/SHASUMS256-v${ver}.txt"

  mkdir -p "$cache_dir" "$dest_node_dir/bin"
  note "Fetching Node.js v${ver} (${tgz_name}) + SHASUMS256.txt..."
  download_url "$base_url/SHASUMS256.txt" "$sums_path"
  if [ ! -f "$tgz_path" ]; then
    download_url "$base_url/$tgz_name" "$tgz_path"
  fi

  local expected actual
  expected=$(awk -v f="$tgz_name" '$2 == f || $2 == ("./" f) { print tolower($1); exit }' "$sums_path")
  [ -n "$expected" ] || die "could not find $tgz_name in SHASUMS256.txt"
  local pinned
  pinned=$(node_pin "$ver" "$ARCH")
  if [ -n "$pinned" ] && [ "$expected" != "$pinned" ]; then
    die "Node.js SHASUMS256.txt for $tgz_name ($expected) does not match the pinned SHA-256 ($pinned)"
  fi
  actual=$(sha256_file "$tgz_path")
  if [ "$actual" != "$expected" ]; then
    rm -f "$tgz_path"
    die "SHA-256 mismatch for $tgz_name: expected $expected, got $actual"
  fi
  note "Verified Node.js SHA-256: $actual"

  local extract_tmp
  extract_tmp=$(mktemp -d "${TMPDIR:-/tmp}/kriya-mac-node.XXXXXX")
  local inner="node-v${ver}-darwin-${ARCH}"
  tar -xzf "$tgz_path" -C "$extract_tmp" "$inner/bin/node"
  cp "$extract_tmp/$inner/bin/node" "$dest_node_dir/bin/node"
  chmod 0755 "$dest_node_dir/bin/node"
  if tar -xzf "$tgz_path" -C "$extract_tmp" "$inner/lib/node_modules/npm" >/dev/null 2>&1; then
    mkdir -p "$dest_node_dir/lib/node_modules"
    rm -rf "$dest_node_dir/lib/node_modules/npm"
    cp -R -P "$extract_tmp/$inner/lib/node_modules/npm" "$dest_node_dir/lib/node_modules/npm"
    for _cli in npm-cli.js npx-cli.js; do
      [ ! -f "$dest_node_dir/lib/node_modules/npm/bin/$_cli" ] || chmod 0755 "$dest_node_dir/lib/node_modules/npm/bin/$_cli"
    done
  fi
  for _nb in npm npx; do
    if tar -xzf "$tgz_path" -C "$extract_tmp" "$inner/bin/$_nb" >/dev/null 2>&1; then
      rm -f "$dest_node_dir/bin/$_nb"
      cp -P "$extract_tmp/$inner/bin/$_nb" "$dest_node_dir/bin/$_nb"
      [ -L "$dest_node_dir/bin/$_nb" ] || chmod 0755 "$dest_node_dir/bin/$_nb"
    fi
  done
  if tar -xzf "$tgz_path" -C "$extract_tmp" "$inner/LICENSE" >/dev/null 2>&1; then
    cp "$extract_tmp/$inner/LICENSE" "$dest_node_dir/LICENSE"
  fi
  rm -rf "$extract_tmp"
}

# Download the pinned Electron darwin zip, check its SHA-256 against the pin above AND the release's SHASUMS256.txt,
# and turn Electron.app into Kriya One.app: Contents/MacOS/Electron -> KriyaOne, Frameworks as they are, default_app
# and Electron's icon removed. The shell itself (Resources/app) and Info.plist are written by main().
bundle_electron() {
  local app_dir="$1"
  local cache_dir="$2"
  local ver="${ELECTRON_VERSION#v}"
  local dist_url="${KRIYA_ELECTRON_DIST_URL:-https://github.com/electron/electron/releases/download}"
  local base_url="${dist_url%/}/v${ver}"
  local zip_name="electron-v${ver}-darwin-${ARCH}.zip"
  local zip_path="$cache_dir/$zip_name"
  local sums_path="$cache_dir/SHASUMS256-electron-v${ver}.txt"
  local pinned
  pinned=$(electron_pin "$ver" "$ARCH")

  mkdir -p "$cache_dir"
  note "Fetching Electron v${ver} (${zip_name}) + SHASUMS256.txt..."
  download_url "$base_url/SHASUMS256.txt" "$sums_path"
  if [ ! -f "$zip_path" ]; then
    download_url "$base_url/$zip_name" "$zip_path"
  fi

  local expected actual
  expected=$(awk -v f="$zip_name" '$2 == f || $2 == ("*" f) { print tolower($1); exit }' "$sums_path")
  [ -n "$expected" ] || die "could not find $zip_name in Electron SHASUMS256.txt"
  if [ -n "$pinned" ] && [ "$expected" != "$pinned" ]; then
    die "Electron SHASUMS256.txt for $zip_name ($expected) does not match the pinned SHA-256 ($pinned)"
  fi
  [ -n "$pinned" ] || note "warning: Electron v${ver} (${ARCH}) is not the pinned v${DEFAULT_ELECTRON_VERSION} (x64: v${X64_ELECTRON_VERSION}); checking SHASUMS256.txt only"
  actual=$(sha256_file "$zip_path")
  if [ "$actual" != "$expected" ]; then
    rm -f "$zip_path"
    die "SHA-256 mismatch for $zip_name: expected $expected, got $actual"
  fi
  note "Verified Electron SHA-256: $actual"

  local extract_tmp
  extract_tmp=$(mktemp -d "${TMPDIR:-/tmp}/kriya-mac-electron.XXXXXX")
  if [ "$HOST_OS" = Darwin ] && command -v ditto >/dev/null 2>&1; then
    ditto -x -k "$zip_path" "$extract_tmp"
  elif command -v unzip >/dev/null 2>&1; then
    unzip -q "$zip_path" -d "$extract_tmp"
  else
    rm -rf "$extract_tmp"
    die "need unzip (or ditto on macOS) to unpack $zip_name"
  fi
  [ -x "$extract_tmp/Electron.app/Contents/MacOS/Electron" ] || { rm -rf "$extract_tmp"; die "$zip_name has no Electron.app/Contents/MacOS/Electron"; }
  rm -rf "$app_dir"
  mv "$extract_tmp/Electron.app" "$app_dir"
  mv "$app_dir/Contents/MacOS/Electron" "$app_dir/Contents/MacOS/KriyaOne"
  rm -f "$app_dir/Contents/Resources/default_app.asar" "$app_dir/Contents/Resources/electron.icns"
  mkdir -p "$app_dir/Contents/Resources/licenses"
  [ ! -f "$extract_tmp/LICENSE" ] || cp "$extract_tmp/LICENSE" "$app_dir/Contents/Resources/licenses/electron-LICENSE"
  [ ! -f "$extract_tmp/LICENSES.chromium.html" ] || cp "$extract_tmp/LICENSES.chromium.html" "$app_dir/Contents/Resources/licenses/LICENSES.chromium.html"
  rm -rf "$extract_tmp"
}

build_icns() {
  local src_png="$1"
  local out_icns="$2"
  local out_png="$3"
  cp "$src_png" "$out_png"

  if [ "$HOST_OS" = Darwin ] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    local iconset
    iconset=$(mktemp -d "${TMPDIR:-/tmp}/kriya-iconset.XXXXXX")
    local dir="$iconset/AppIcon.iconset"
    mkdir -p "$dir"
    sips -z 16 16 "$src_png" --out "$dir/icon_16x16.png" >/dev/null
    sips -z 32 32 "$src_png" --out "$dir/icon_16x16@2x.png" >/dev/null
    sips -z 32 32 "$src_png" --out "$dir/icon_32x32.png" >/dev/null
    sips -z 64 64 "$src_png" --out "$dir/icon_32x32@2x.png" >/dev/null
    sips -z 128 128 "$src_png" --out "$dir/icon_128x128.png" >/dev/null
    sips -z 256 256 "$src_png" --out "$dir/icon_128x128@2x.png" >/dev/null
    sips -z 256 256 "$src_png" --out "$dir/icon_256x256.png" >/dev/null
    sips -z 512 512 "$src_png" --out "$dir/icon_256x256@2x.png" >/dev/null
    cp "$src_png" "$dir/icon_512x512.png"
    iconutil -c icns "$dir" -o "$out_icns"
    rm -rf "$iconset"
    return 0
  fi

  # Portable Apple ICNS container wrapping the 512x512 PNG in an official 'ic09' chunk (spec-valid on macOS 10.5+).
  node -e '
    const fs = require("node:fs");
    const png = fs.readFileSync(process.argv[1]);
    const chunkLen = 8 + png.length;
    const totalLen = 8 + chunkLen;
    const out = Buffer.alloc(totalLen);
    out.write("icns", 0, 4, "ascii");
    out.writeUInt32BE(totalLen, 4);
    out.write("ic09", 8, 4, "ascii");
    out.writeUInt32BE(chunkLen, 12);
    png.copy(out, 16);
    fs.writeFileSync(process.argv[2], out);
  ' "$src_png" "$out_icns"
}

write_info_plist() {
  local plist_path="$1"
  local ver_xml
  ver_xml=$(xml_escape "$VERSION")
  local primary_arch="arm64"
  local secondary_arch="x86_64"
  if [ "$ARCH" = x64 ]; then
    primary_arch="x86_64"
    secondary_arch="arm64"
  fi
  cat >"$plist_path" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>KriyaOne</string>
  <key>CFBundleIconFile</key>
  <string>kriya.icns</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${ver_xml}</string>
  <key>CFBundleSignature</key>
  <string>????</string>
  <key>CFBundleVersion</key>
  <string>${ver_xml}</string>
  <key>LSArchitecturePriority</key>
  <array>
    <string>${primary_arch}</string>
    <string>${secondary_arch}</string>
  </array>
  <key>LSMinimumSystemVersion</key>
  <string>${MIN_MACOS}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.productivity</string>
  <key>LSEnvironment</key>
  <dict>
    <key>MallocNanoZone</key>
    <string>0</string>
  </dict>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSMainNibFile</key>
  <string>MainMenu</string>
  <key>NSPrincipalClass</key>
  <string>AtomApplication</string>
  <key>NSRequiresAquaSystemAppearance</key>
  <false/>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
  <true/>
  <key>NSQuitAlwaysKeepsWindows</key>
  <false/>
  <key>NSMicrophoneUsageDescription</key>
  <string>Kriya One uses the microphone when you talk to your assistant by voice.</string>
  <key>NSAudioCaptureUsageDescription</key>
  <string>Kriya One uses audio capture when you talk to your assistant by voice.</string>
  <key>NSAppleEventsUsageDescription</key>
  <string>Kriya One pastes the words you dictate into the app you are using.</string>
</dict>
</plist>
EOF
}

write_launcher() {
  local launcher_path="$1"
  cat >"$launcher_path" <<'EOF'
#!/bin/sh
# Kriya One macOS backend launcher (Contents/Resources/kriya-launcher). The desktop shell runs it with KRIYA_NO_OPEN=1
# to install/start Kriya (launchd LaunchAgent) and reads the "running at" line; run by hand, it also opens a window.
set -eu

# NAT-UPG2: `--restart` (the desktop shell found the backend running another build: an app replaced while it ran)
# restarts it from this bundle: the plist is synced first, then launchctl kickstart -k.
RESTART=0
case "${1:-}" in
  --restart) RESTART=1 ;;
esac

SELF_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
APP_ROOT=$(CDPATH='' cd -- "$SELF_DIR/kriya" && pwd -P)
BUNDLED_NODE_BIN="$SELF_DIR/node/bin"
KDIR="${KRIYA_DIR:-$HOME/Kriya}"
EFFECTIVE_SELF="${KRIYA_MACOS_SELF_DIR:-$SELF_DIR}"

alert() {
  _msg="$1"
  printf 'Kriya One: %s\n' "$_msg" >&2
  if [ "$(uname -s)" = Darwin ] && command -v osascript >/dev/null 2>&1; then
    osascript -e "display alert \"Kriya One\" message \"$_msg\" as critical" >/dev/null 2>&1 || true
  fi
}

# U5: Detect macOS App Translocation or running directly from a mounted DMG (/Volumes/...).
case "$EFFECTIVE_SELF" in
  */AppTranslocation/*)
    alert "Kriya One is running from a temporary macOS App Translocation path. Drag Kriya One.app into /Applications and open it from there."
    exit 1
    ;;
  /Volumes/*)
    if [ "${KRIYA_ALLOW_VOLUMES:-0}" != 1 ]; then
      alert "Kriya One is running directly from a mounted disk image (/Volumes/...). Drag Kriya One.app into /Applications and open it from there."
      exit 1
    fi
    ;;
esac

# Prefer bundled standalone Node.js 24 (+ npm/npx) inside Kriya One.app FIRST (zero Node.js, zero Homebrew, zero Docker required),
# and always include user engine CLI folders (~/.local/bin, ~/.npm-global/bin, ~/.claude/local).
USER_CLI_PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$HOME/.claude/local"
if [ -x "$BUNDLED_NODE_BIN/node" ]; then
  PATH="$BUNDLED_NODE_BIN:${PATH}:$USER_CLI_PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin"
elif [ -x "$KDIR/engine/node/bin/node" ]; then
  PATH="$KDIR/engine/node/bin:${PATH}:$USER_CLI_PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin"
else
  PATH="${PATH}:$USER_CLI_PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/current/bin"
fi
export PATH

if command -v node >/dev/null 2>&1; then
  NODE_VER_RAW=$(node -v 2>/dev/null || true)
  NODE_VER=${NODE_VER_RAW#v}
  NODE_MAJOR=${NODE_VER%%.*}
  NODE_REST=${NODE_VER#*.}
  NODE_MINOR=${NODE_REST%%.*}
  case "$NODE_MAJOR" in ''|*[!0-9]*) NODE_MAJOR=0 ;; esac
  case "$NODE_MINOR" in ''|*[!0-9]*) NODE_MINOR=0 ;; esac
  if { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -ge 6 ] && [ "$NODE_MINOR" -le 17 ]; } || { [ "$NODE_MAJOR" -eq 23 ] && [ "$NODE_MINOR" -lt 6 ]; }; then
    case " ${NODE_OPTIONS:-} " in
      *" --experimental-strip-types "*) ;;
      *) NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--experimental-strip-types" ;;
    esac
    case " ${NODE_OPTIONS:-} " in
      *" --no-warnings "*) ;;
      *) NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--no-warnings" ;;
    esac
    export NODE_OPTIONS
  fi
fi

NAME="${KRIYA_ONE_NAME:-assistant}"
# NAT-TESTSAFE3: under node:test (NODE_TEST_CONTEXT), never this computer's own Kriya, as kriya-native.sh
# (NAT-TESTSAFE1): not the default name "assistant", and on macOS only with a KRIYA_LAUNCH_AGENTS_DIR of the test's
# own. A test once rewrote the founder's real in.getkriya.one.assistant.plist to a temp bundle from here.
if [ -n "${NODE_TEST_CONTEXT:-}" ]; then
  [ "$NAME" != assistant ] || { printf 'Kriya One: refused under node:test: KRIYA_ONE_NAME=assistant is this computer'\''s own Kriya (use a t2-* name)\n' >&2; exit 1; }
  if [ "${KRIYA_NATIVE_OS:-$(uname -s)}" = Darwin ]; then
    case "${KRIYA_LAUNCH_AGENTS_DIR:-}" in
      ''|"$HOME/Library/LaunchAgents"|"$HOME/Library/LaunchAgents/") printf 'Kriya One: refused under node:test: set KRIYA_LAUNCH_AGENTS_DIR to a test folder (not ~/Library/LaunchAgents)\n' >&2; exit 1 ;;
    esac
  fi
fi
PORT="${KRIYA_ONE_PORT:-8810}"
BIND="${KRIYA_ONE_BIND:-127.0.0.1}"
INSTDIR="$KDIR/$NAME"
ENVFILE="$INSTDIR/kriya-one.env"
SAVED_APP_ROOT=""

if [ -f "$ENVFILE" ]; then
  while IFS= read -r _line; do
    case "$_line" in ""|\#*) continue ;; esac
    _k=${_line%%=*}
    _v=${_line#*=}
    case "$_v" in
      \'*\') _v=${_v#\'}; _v=${_v%\'} ;;
      \"*\") _v=${_v#\"}; _v=${_v%\"} ;;
    esac
    case "$_k" in
      KRIYA_ONE_PORT) [ -n "${KRIYA_ONE_PORT:-}" ] || PORT="$_v" ;;
      KRIYA_ONE_BIND) [ -n "${KRIYA_ONE_BIND:-}" ] || BIND="$_v" ;;
      KRIYA_APP_ROOT) SAVED_APP_ROOT="$_v" ;;
    esac
  done <"$ENVFILE"
fi

# O6: Multi-instance port collision check for a fresh named instance when port is already in use.
if [ ! -f "$ENVFILE" ] && [ -z "${KRIYA_ONE_PORT:-}" ] && command -v node >/dev/null 2>&1; then
  _picked_port=$(node "$APP_ROOT/scripts/native-start.mjs" --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --pick-port 2>/dev/null || true)
  case "$_picked_port" in
    ''|*[!0-9]*) ;;
    *) PORT="$_picked_port" ;;
  esac
fi

URL="http://$BIND:$PORT/"

# U5: Always rewrite LaunchAgent plist paths whenever Kriya One.app's real bundle path changes.
# NAT-UPG1: and when its WorkingDirectory is still the bundle (an install from before NAT-UPG1): it must be $INSTDIR.
sync_launch_agent_plist() {
  _la_dir="${KRIYA_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  _plist="$_la_dir/in.getkriya.one.$NAME.plist"
  [ -f "$_plist" ] || return 0
  if grep -Fq "<string>$APP_ROOT/server/main.ts</string>" "$_plist" 2>/dev/null && grep -Fq "<string>$APP_ROOT</string>" "$_plist" 2>/dev/null && grep -Fq "<string>$INSTDIR</string>" "$_plist" 2>/dev/null; then
    return 0
  fi
  if command -v node >/dev/null 2>&1; then
    _tmp_plist="$_plist.tmp.$$"
    if node "$APP_ROOT/scripts/native-start.mjs" --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --print-plist >"$_tmp_plist" 2>/dev/null && [ -s "$_tmp_plist" ]; then
      mv -f "$_tmp_plist" "$_plist"
      printf 'Kriya One: updated LaunchAgent plist paths to %s\n' "$APP_ROOT" >&2
      if [ "$(uname -s)" = Darwin ] && command -v launchctl >/dev/null 2>&1; then
        _dom="gui/$(id -u)"
        launchctl bootout "$_dom/in.getkriya.one.$NAME" >/dev/null 2>&1 || true
        launchctl bootstrap "$_dom" "$_plist" >/dev/null 2>&1 || true
        PLIST_RELOADED=1
      fi
    else
      rm -f "$_tmp_plist"
    fi
  fi
}

# NAT-UPG2: restart the backend from this bundle. A plist that sync_launch_agent_plist just reloaded (bootout +
# bootstrap) already runs it; else launchctl kickstart -k the LaunchAgent; else (no launchd job) kriya-native.sh.
PLIST_RELOADED=0
restart_backend() {
  _dom="gui/$(id -u)"
  _lbl="in.getkriya.one.$NAME"
  if command -v launchctl >/dev/null 2>&1 && launchctl print "$_dom/$_lbl" >/dev/null 2>&1; then
    if [ "$PLIST_RELOADED" = 1 ]; then
      printf 'Kriya One: %s reloaded from %s: NAT-UPG2\n' "$_lbl" "$APP_ROOT" >&2
      return 0
    fi
    printf 'Kriya One: restarting %s (launchctl kickstart -k): NAT-UPG2\n' "$_lbl" >&2
    launchctl kickstart -k "$_dom/$_lbl"
    return
  fi
  printf 'Kriya One: restarting Kriya from %s (kriya-native.sh restart): NAT-UPG2\n' "$APP_ROOT" >&2
  if [ -f "$ENVFILE" ]; then
    sh "$APP_ROOT/deploy/one/kriya-native.sh" restart --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --app-root "$APP_ROOT"
  else
    sh "$APP_ROOT/deploy/one/kriya-native.sh" install --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --app-root "$APP_ROOT"
  fi
}

healthy() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "http://$BIND:$PORT/healthz" >/dev/null 2>&1
  else
    node -e "fetch('http://$BIND:$PORT/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1
  fi
}

wait_healthy() {
  _tries=0
  _max="${1:-60}"
  while [ "$_tries" -lt "$_max" ]; do
    if healthy; then
      return 0
    fi
    sleep 0.5
    _tries=$((_tries + 1))
  done
  return 1
}

find_chromium_macos() {
  if [ -n "${KRIYA_APP_BROWSER:-}" ] && [ -x "$KRIYA_APP_BROWSER" ]; then
    printf '%s\n' "$KRIYA_APP_BROWSER"
    return 0
  fi
  for _dir in "${KRIYA_MACOS_APP_DIR:-/Applications}" "${KRIYA_MACOS_USER_APP_DIR:-$HOME/Applications}"; do
    [ -d "$_dir" ] || continue
    for _rel in \
      "Google Chrome.app/Contents/MacOS/Google Chrome" \
      "Brave Browser.app/Contents/MacOS/Brave Browser" \
      "Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
      "Chromium.app/Contents/MacOS/Chromium"; do
      if [ -x "$_dir/$_rel" ]; then
        printf '%s\n' "$_dir/$_rel"
        return 0
      fi
    done
  done
  return 1
}

open_ui() {
  _profile="$INSTDIR/ui-profile"
  if [ "${KRIYA_OPEN_BROWSER:-app}" != "default" ]; then
    _browser=$(find_chromium_macos || true)
    if [ -n "$_browser" ]; then
      mkdir -p "$_profile"
      nohup "$_browser" \
        "--app=$URL" \
        "--user-data-dir=$_profile" \
        --no-first-run \
        --no-default-browser-check \
        >/dev/null 2>&1 &
      return 0
    fi
  fi
  if [ -x "${KRIYA_OPEN_BIN:-/usr/bin/open}" ]; then
    "${KRIYA_OPEN_BIN:-/usr/bin/open}" "$URL" >/dev/null 2>&1 || true
  elif command -v open >/dev/null 2>&1; then
    open "$URL" >/dev/null 2>&1 || true
  else
    printf 'Kriya One is running at %s\n' "$URL"
  fi
}

sync_launch_agent_plist

if [ "$RESTART" = 1 ]; then
  if ! restart_backend; then
    alert "Kriya One could not restart Kriya on $URL. Check logs in $INSTDIR/logs/server.log"
    exit 1
  fi
elif ! healthy; then
  _cmd=install
  if [ -f "$ENVFILE" ] && { [ -z "$SAVED_APP_ROOT" ] || [ "$SAVED_APP_ROOT" = "$APP_ROOT" ]; }; then
    _cmd=start
  fi
  if ! sh "$APP_ROOT/deploy/one/kriya-native.sh" "$_cmd" --name "$NAME" --port "$PORT" --bind "$BIND" --data "$KDIR" --app-root "$APP_ROOT"; then
    alert "Kriya One failed to start on $URL. Check logs in $INSTDIR/logs/server.log"
    exit 1
  fi
fi

if [ "${KRIYA_NO_OPEN:-0}" != 1 ]; then
  # Wait cleanly for /healthz 200 (up to 30s) before opening the UI so users never see connection refused.
  if ! wait_healthy 60; then
    alert "Kriya One did not become ready on $URL. Check logs in $INSTDIR/logs/server.log"
    exit 1
  fi
  open_ui
else
  printf 'Kriya One is running at %s\n' "$URL"
fi
EOF
  chmod 0755 "$launcher_path"
  if [ "$FLAVOR" = lab ]; then
    # Kriya One Lab: always its own data folder and instance (never ~/Kriya/assistant), port 8830 by default.
    local _tmp="$launcher_path.lab"
    # shellcheck disable=SC2016 # the launcher's own literal lines, $HOME and ${...} included
    sed -e 's|^KDIR="${KRIYA_DIR:-$HOME/Kriya}"$|KDIR="$HOME/KriyaLab"|' \
      -e 's|^NAME="${KRIYA_ONE_NAME:-assistant}"$|NAME=lab|' \
      -e 's|^PORT="${KRIYA_ONE_PORT:-8810}"$|PORT="${KRIYA_ONE_PORT:-8830}"|' "$launcher_path" >"$_tmp"
    mv -f "$_tmp" "$launcher_path"
    chmod 0755 "$launcher_path"
    # shellcheck disable=SC2016 # literal lines, as above
    grep -qx 'KDIR="$HOME/KriyaLab"' "$launcher_path" && grep -qx 'NAME=lab' "$launcher_path" && grep -qx 'PORT="${KRIYA_ONE_PORT:-8830}"' "$launcher_path" ||
      die "lab launcher: the instance defaults were not replaced"
  fi
}

# NAT-UPG2: Resources/kriya/BUILD_ID = <version>+<commit>[.dirty].<UTC time> (KRIYA_BUILD_ID to set it): /healthz
# reports it, and the desktop shell restarts a backend whose build is not its bundle's.
write_build_id() {
  local _id="${KRIYA_BUILD_ID:-}"
  if [ -z "$_id" ]; then
    local _sha
    _sha=$(git -C "$REPO" rev-parse --short=12 HEAD 2>/dev/null || true)
    [ -n "$_sha" ] || _sha=nogit
    if [ "$_sha" != nogit ] && [ -n "$(git -C "$REPO" status --porcelain --untracked-files=no 2>/dev/null | head -n 1)" ]; then
      _sha="$_sha.dirty"
    fi
    _id="${VERSION}+${_sha}.$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  printf '%s\n' "$_id" >"$1"
}

# --no-electron test builds: Contents/MacOS/KriyaOne hands over to kriya-launcher (browser window, no desktop shell).
write_shell_stub() {
  cat >"$1" <<'EOF'
#!/bin/sh
# Kriya One (build without the desktop shell): start Kriya and open it in a browser window.
set -eu
SELF_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
KRIYA_MACOS_SELF_DIR="${KRIYA_MACOS_SELF_DIR:-$SELF_DIR}"
export KRIYA_MACOS_SELF_DIR
exec /bin/sh "$SELF_DIR/../Resources/kriya-launcher" "$@"
EOF
  chmod 0755 "$1"
}

verify_bundle() {
  local app_dir="$1"
  for _req in \
    "$app_dir/Contents/Info.plist" \
    "$app_dir/Contents/PkgInfo" \
    "$app_dir/Contents/MacOS/KriyaOne" \
    "$app_dir/Contents/Resources/kriya.icns" \
    "$app_dir/Contents/Resources/kriya-launcher" \
    "$app_dir/Contents/Resources/app/package.json" \
    "$app_dir/Contents/Resources/app/main.mjs" \
    "$app_dir/Contents/Resources/app/lib.mjs" \
    "$app_dir/Contents/Resources/app/flavor.mjs" \
    "$app_dir/Contents/Resources/app/updater.mjs" \
    "$app_dir/Contents/Resources/app/coachwin.mjs" \
    "$app_dir/Contents/Resources/app/companionwin.mjs" \
    "$app_dir/Contents/Resources/app/universewin.mjs" \
    "$app_dir/Contents/Resources/app/shortcut.mjs" \
    "$app_dir/Contents/Resources/app/appsmac.mjs" \
    "$app_dir/Contents/Resources/app/appssetup.mjs" \
    "$app_dir/Contents/Resources/app/dictation.mjs" \
    "$app_dir/Contents/Resources/app/kriyadir.mjs" \
    "$app_dir/Contents/Resources/app/preload.cjs" \
    "$app_dir/Contents/Resources/app/splash.html" \
    "$app_dir/Contents/Resources/app/icons/trayTemplate.png" \
    "$app_dir/Contents/Resources/kriya/server/main.ts" \
    "$app_dir/Contents/Resources/kriya/server/nativeguard.ts" \
    "$app_dir/Contents/Resources/kriya/bin/kriya-native-shell.mjs" \
    "$app_dir/Contents/Resources/kriya/bin/guard-shell/bash" \
    "$app_dir/Contents/Resources/kriya/bin/kriya-cli/kriya" \
    "$app_dir/Contents/Resources/kriya/bin/kriya-cli/kriya-tool" \
    "$app_dir/Contents/Resources/kriya/scripts/native-start.mjs" \
    "$app_dir/Contents/Resources/kriya/deploy/one/kriya-native.sh" \
    "$app_dir/Contents/Resources/kriya/deploy/one/install-app.sh" \
    "$app_dir/Contents/Resources/kriya/package.json" \
    "$app_dir/Contents/Resources/kriya/VERSION" \
    "$app_dir/Contents/Resources/kriya/BUILD_ID"; do
    [ -e "$_req" ] || die "verification failed: missing $_req"
  done
  [ -x "$app_dir/Contents/MacOS/KriyaOne" ] || die "verification failed: Contents/MacOS/KriyaOne is not executable"
  [ -x "$app_dir/Contents/Resources/kriya-launcher" ] || die "verification failed: Contents/Resources/kriya-launcher is not executable"
  if [ "$BUNDLE_ELECTRON" = 1 ]; then
    [ -d "$app_dir/Contents/Frameworks/Electron Framework.framework" ] || die "verification failed: missing Contents/Frameworks/Electron Framework.framework"
    [ ! -e "$app_dir/Contents/Resources/default_app.asar" ] || die "verification failed: Electron default_app.asar must be removed"
  fi
  grep -q '<key>NSMicrophoneUsageDescription</key>' "$app_dir/Contents/Info.plist" || die "verification failed: Info.plist lacks NSMicrophoneUsageDescription"
  if [ "$BUNDLE_NODE" = 1 ]; then
    [ -x "$app_dir/Contents/Resources/node/bin/node" ] || die "verification failed: missing bundled Contents/Resources/node/bin/node"
    [ -e "$app_dir/Contents/Resources/node/bin/npm" ] || [ -L "$app_dir/Contents/Resources/node/bin/npm" ] || die "verification failed: missing bundled Contents/Resources/node/bin/npm"
    [ -e "$app_dir/Contents/Resources/node/bin/npx" ] || [ -L "$app_dir/Contents/Resources/node/bin/npx" ] || die "verification failed: missing bundled Contents/Resources/node/bin/npx"
    [ -d "$app_dir/Contents/Resources/node/lib/node_modules/npm" ] || die "verification failed: missing bundled Contents/Resources/node/lib/node_modules/npm"
  fi
  if command -v plutil >/dev/null 2>&1; then
    plutil -lint "$app_dir/Contents/Info.plist" >/dev/null || die "Info.plist failed plutil -lint"
  fi
  # V2 core size gate: never bundle on-demand native voice engines (onnxruntime-node or audiocpp_server).
  if [ "$BUNDLE_TMUX" = 1 ]; then
    [ -x "$app_dir/Contents/Resources/kriya/vendor/tmux/bin/tmux" ] || die "verification failed: missing Contents/Resources/kriya/vendor/tmux/bin/tmux"
    "$app_dir/Contents/Resources/kriya/vendor/tmux/bin/tmux" -V >/dev/null 2>&1 || die "verification failed: the bundled tmux does not run"
  fi
  # NAT-TOOLS2: bundled uv, relocatable CPython, and portable Git (unmodified Git 2.56.1 + licences).
  if [ "$BUNDLE_PROGTOOLS" = 1 ]; then
    local _pt="$app_dir/Contents/Resources/kriya/vendor/progtools"
    for _p in uv/bin/uv python/bin/python3 git/shim/git git/bin/git VERSION licenses/SOURCE.txt licenses/git-LICENSE.txt licenses/python-LICENSE.txt licenses/uv-LICENSE.txt; do
      [ -e "$_pt/$_p" ] || die "verification failed: missing bundled programming tool file vendor/progtools/$_p"
    done
    [ -x "$_pt/uv/bin/uv" ] || die "verification failed: vendor/progtools/uv/bin/uv is not executable"
    [ -x "$_pt/python/bin/python3" ] || die "verification failed: vendor/progtools/python/bin/python3 is not executable"
    [ -x "$_pt/git/shim/git" ] || die "verification failed: vendor/progtools/git/shim/git is not executable"
  fi
  if [ -d "$app_dir/Contents/Resources/kriya/node_modules/onnxruntime-node" ]; then
    die "verification failed: onnxruntime-node must not be bundled in core Kriya One.app (downloaded on demand into ~/Kriya/engine/)"
  fi
  if grep -q . <<<"$(find "$app_dir" \( -name 'audiocpp_server' -o -name 'libonnxruntime*.dylib' \) 2>/dev/null)"; then
    die "verification failed: native voice binary (audiocpp_server or libonnxruntime) must not be bundled in core Kriya One.app"
  fi
}

# Kriya One Lab only: Resources/app/lab-flavor.json (desktop/flavor.mjs reads it: name, app id, instance, port, CDP) and the
# control sidecar (test/real-env/sidecar/) in Resources/kriya/lab/sidecar/. A release never has either
# (scripts/release-no-test-hooks.mjs fails it).
write_lab_files() {
  local shell_root="$1" app_root="$2" _sha
  _sha=$(git -C "$REPO" rev-parse --short=12 HEAD 2>/dev/null || printf nogit)
  node -e '
    const fs = require("node:fs");
    const [file, commit, version] = process.argv.slice(1);
    const j = { flavor: "lab", title: "Kriya One Lab", appUserModelId: "in.getkriya.one.lab", instance: "lab", dataDirName: "KriyaLab", port: 8830, cdpPort: 0, version, commit, builtAt: new Date().toISOString() };
    fs.writeFileSync(file, JSON.stringify(j, null, 2) + "\n");
  ' "$shell_root/lab-flavor.json" "$_sha" "$VERSION"
  [ -d "$REPO/test/real-env/sidecar" ] || die "lab flavour: test/real-env/sidecar is missing"
  mkdir -p "$app_root/lab"
  cp -R "$REPO/test/real-env/sidecar" "$app_root/lab/sidecar"
}

main() {
  OUT_DIR="$REPO/dist/macos-native"
  VERSION=$(tr -d ' \t\r\n' <"$REPO/VERSION")
  ARCH="arm64"
  NODE_VERSION="${KRIYA_NODE_VERSION:-}"
  ELECTRON_VERSION="${KRIYA_ELECTRON_VERSION:-}"
  BUNDLE_ELECTRON=1
  BUNDLE_NODE=1
  INCLUDE_NM=1
  MAKE_TAR=1
  MAKE_DMG=1
  PACKAGE_CHECK=1
  BUNDLE_TMUX=1
  BUNDLE_PROGTOOLS=auto
  HOST_OS="${KRIYA_PACKAGE_OS:-$(uname -s)}"
  FLAVOR="${KRIYA_BUILD_FLAVOR:-release}"

  while [ $# -gt 0 ]; do
    case "$1" in --*=*) _o="$1"; shift; set -- "${_o%%=*}" "${_o#*=}" "$@" ;; esac
    case "$1" in
      --out) [ $# -ge 2 ] || die "--out needs a directory"; OUT_DIR="$2"; shift 2 ;;
      --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift 2 ;;
      --arch) [ $# -ge 2 ] || die "--arch needs arm64 or x64"; ARCH="$2"; shift 2 ;;
      --node-version) [ $# -ge 2 ] || die "--node-version needs a value"; NODE_VERSION="$2"; shift 2 ;;
      --electron-version) [ $# -ge 2 ] || die "--electron-version needs a value"; ELECTRON_VERSION="$2"; shift 2 ;;
      --no-electron) BUNDLE_ELECTRON=0; shift ;;
      --no-node-bundle) BUNDLE_NODE=0; shift ;;
      --no-node-modules) INCLUDE_NM=0; shift ;;
      --no-tar) MAKE_TAR=0; shift ;;
      --no-dmg) MAKE_DMG=0; shift ;;
      --no-package-check) PACKAGE_CHECK=0; shift ;;
      --no-tmux) BUNDLE_TMUX=0; shift ;;
      --no-progtools) BUNDLE_PROGTOOLS=0; shift ;;
      --progtools) BUNDLE_PROGTOOLS=1; shift ;;
      --flavor) [ $# -ge 2 ] || die "--flavor needs release or lab"; FLAVOR="$2"; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown option '$1' (run with --help)" ;;
    esac
  done

  case "$ARCH" in
    arm64) MIN_MACOS="${KRIYA_MIN_MACOS:-$DEFAULT_MIN_MACOS}"; NODE_VERSION="${NODE_VERSION:-$DEFAULT_NODE_VERSION}"; ELECTRON_VERSION="${ELECTRON_VERSION:-$DEFAULT_ELECTRON_VERSION}" ;;
    x64) MIN_MACOS="${KRIYA_MIN_MACOS:-$X64_MIN_MACOS}"; NODE_VERSION="${NODE_VERSION:-$X64_NODE_VERSION}"; ELECTRON_VERSION="${ELECTRON_VERSION:-$X64_ELECTRON_VERSION}" ;;
    *) die "unsupported --arch '$ARCH' (use arm64 or x64)" ;;
  esac
  [ -n "$VERSION" ] || die "VERSION is empty"
  case "$FLAVOR" in
    release) APP_NAME="Kriya One"; BUNDLE_ID="in.getkriya.one"; FILE_PREFIX="Kriya-One" ;;
    lab) APP_NAME="Kriya One Lab"; BUNDLE_ID="in.getkriya.one.lab"; FILE_PREFIX="Kriya-One-Lab" ;;
    *) die "unknown --flavor '$FLAVOR' (use release or lab)" ;;
  esac

  mkdir -p "$OUT_DIR"
  OUT_DIR=$(CDPATH='' cd -- "$OUT_DIR" && pwd -P)

  local app_dir="$OUT_DIR/$APP_NAME.app"
  local contents="$app_dir/Contents"
  local app_root="$contents/Resources/kriya"
  local shell_root="$contents/Resources/app"

  say "Building unsigned $APP_NAME.app (v${VERSION}, ${ARCH}, ${FLAVOR}, macOS ${MIN_MACOS}+) in ${OUT_DIR}"
  rm -rf "$app_dir"
  if [ "$BUNDLE_ELECTRON" = 1 ]; then
    bundle_electron "$app_dir" "${KRIYA_ELECTRON_CACHE:-$OUT_DIR/.cache}"
  fi
  mkdir -p "$contents/MacOS" "$contents/Resources" "$app_root/scripts" "$app_root/deploy/one" "$shell_root"

  write_info_plist "$contents/Info.plist"
  printf 'APPL????' >"$contents/PkgInfo"
  write_launcher "$contents/Resources/kriya-launcher"
  [ "$BUNDLE_ELECTRON" = 1 ] || write_shell_stub "$contents/MacOS/KriyaOne"

  # The desktop shell (Electron loads Resources/app): plain files, no build step; version stamped from VERSION.
  for _f in main.mjs lib.mjs flavor.mjs kriyadir.mjs updater.mjs dictation.mjs preload.cjs splash.html welcome.html companionwin.mjs universewin.mjs shortcut.mjs appsmac.mjs appssetup.mjs coachwin.mjs; do
    cp "$REPO/desktop/$_f" "$shell_root/$_f"
  done
  cp -R "$REPO/desktop/icons" "$shell_root/icons"
  node -e '
    const fs = require("node:fs");
    const [src, dst, version] = process.argv.slice(1);
    const pkg = JSON.parse(fs.readFileSync(src, "utf8"));
    pkg.version = version;
    fs.writeFileSync(dst, JSON.stringify(pkg, null, 2) + "\n");
  ' "$REPO/desktop/package.json" "$shell_root/package.json" "$VERSION"

  local icon_src="$REPO/desktop/icons/icon.png"
  [ -f "$icon_src" ] || die "app icon missing at $icon_src"
  build_icns "$icon_src" "$contents/Resources/kriya.icns" "$contents/Resources/kriya.png"

  for _dir in server web bin tools brands templates; do
    [ -d "$REPO/$_dir" ] || continue
    cp -R "$REPO/$_dir" "$app_root/$_dir"
  done
  rm -rf "$app_root"/tools/*/state
  # NAT-PKG1: Settings → Machines → Add machine serves host/install/install.sh and .ps1 from the app (server/hosts/config.ts
  # hostScripts). 0.5.0's bundle left them out: /host/install.sh answered 500 (scripts/package-check.mjs catches it).
  mkdir -p "$app_root/host"
  cp -R "$REPO/host/install" "$app_root/host/install"

  for _f in package.json package-lock.json VERSION LICENSE NOTICE THIRD_PARTY_LICENSES.md README.md; do
    [ -f "$REPO/$_f" ] || continue
    cp "$REPO/$_f" "$app_root/$_f"
  done
  write_build_id "$app_root/BUILD_ID"
  cp "$REPO/scripts/native-start.mjs" "$app_root/scripts/native-start.mjs"
  # NAT-QA1 3-OS E2E harness (dev diagnostics; the Windows setup ships all of scripts/ too).
  cp "$REPO/scripts/native-e2e-harness.mjs" "$app_root/scripts/native-e2e-harness.mjs"
  cp "$REPO/deploy/one/kriya-native.sh" "$app_root/deploy/one/kriya-native.sh"
  # NAT-UPG3: the one-line installer, which the app's Update button runs (the copy inside the installed app).
  cp "$REPO/deploy/one/install-app.sh" "$app_root/deploy/one/install-app.sh"
  chmod 0755 \
    "$app_root/bin/kriya-native-shell.mjs" \
    "$app_root/bin/kriya-cli/kriya" \
    "$app_root/bin/kriya-cli/kriya-tool" \
    "$app_root/scripts/native-start.mjs" \
    "$app_root/deploy/one/kriya-native.sh" \
    "$app_root/deploy/one/install-app.sh"
  [ ! -f "$app_root/bin/upa" ] || chmod 0755 "$app_root/bin/upa"

  if [ "$INCLUDE_NM" = 1 ] && [ -d "$REPO/node_modules" ]; then
    # A dev checkout (npm ci with dev packages) has the devDependencies and what only they pull in: every package
    # package-lock.json marks "dev" (fast-check, pure-rand, typescript, @types/node, undici-types) stays out, as the
    # Windows packager's `npm ci --omit=dev` leaves them out.
    local dev_pkgs
    dev_pkgs=$(node -e '
      const l = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      for (const [k, v] of Object.entries(l.packages || {})) if (k.startsWith("node_modules/") && v.dev) console.log(k.slice("node_modules/".length));
    ' "$REPO/package-lock.json") || die "could not read the dev-only packages from package-lock.json"
    note "Bundling runtime node_modules (excluding .cache and the dev-only packages: $(printf '%s' "$dev_pkgs" | tr '\n' ' '))..."
    mkdir -p "$app_root/node_modules"
    local nm_real
    nm_real=$(CDPATH='' cd -- "$REPO/node_modules" && pwd -P)
    set -- --exclude='./.cache' --exclude='./typescript' --exclude='./@types'
    local _p
    while IFS= read -r _p; do
      [ -n "$_p" ] || continue
      set -- "$@" --exclude="./$_p"
    done <<EOF
$dev_pkgs
EOF
    tar -C "$nm_real" "$@" -cf - . | tar -C "$app_root/node_modules" -xf -
    # Drop .bin links left dangling by the excluded packages (tsc, tsserver) so codesign --verify --deep --strict is clean.
    [ ! -d "$app_root/node_modules/.bin" ] || find "$app_root/node_modules/.bin" -type l ! -exec test -e {} \; -delete
  fi

  if [ "$BUNDLE_PROGTOOLS" = auto ]; then
    if [ "$BUNDLE_NODE" = 1 ] && [ "$BUNDLE_ELECTRON" = 1 ]; then BUNDLE_PROGTOOLS=1; else BUNDLE_PROGTOOLS=0; fi
  fi

  if [ "$BUNDLE_NODE" = 1 ]; then
    bundle_node "$contents/Resources/node" "${KRIYA_NODE_CACHE:-$OUT_DIR/.cache}"
  fi

  # NAT-TOOLS2: bundle pinned, SHA-256-verified uv, relocatable CPython and portable Git into vendor/progtools.
  if [ "$BUNDLE_PROGTOOLS" = 1 ]; then
    node "$REPO/scripts/bundle-progtools.mjs" --platform darwin --arch "$ARCH" --out "$app_root/vendor/progtools" --cache "${KRIYA_PROGTOOLS_CACHE:-$OUT_DIR/.cache/progtools}" || die "could not bundle programming tools (uv/Python/Git)"
  fi

  # NAT-NOTMUX1: tmux for the sessions (most Macs have none): built here, for this Mac's architecture only.
  if [ "$BUNDLE_TMUX" = 1 ]; then
    if [ "$(uname -s)" != Darwin ]; then
      note "warning: no bundled tmux (it is built on a Mac): this bundle is a test build"
      BUNDLE_TMUX=0
    else
      case "$(uname -m):$ARCH" in arm64:arm64|x86_64:x64) ;; *) die "the bundled tmux is built for this Mac ($(uname -m)): build --arch $ARCH on a matching Mac (or --no-tmux)" ;; esac
      case "$ARCH" in arm64) export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}" ;; x64) export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-12.0}" ;; esac
      bash "$REPO/scripts/build-tmux.sh" "$app_root/vendor/tmux" --cache "${KRIYA_TMUX_CACHE:-$OUT_DIR/.cache/tmux}" || die "could not build the bundled tmux"
      if command -v otool >/dev/null 2>&1; then
        _minos=$(otool -l "$app_root/vendor/tmux/bin/tmux" | awk '/LC_BUILD_VERSION/{f=1} f&&/minos/{print $2; exit}')
        note "Bundled tmux: minos ${_minos:-?} (MACOSX_DEPLOYMENT_TARGET $MACOSX_DEPLOYMENT_TARGET)"
      fi
    fi
  fi

  if [ "$FLAVOR" = lab ]; then
    write_lab_files "$shell_root" "$app_root"
  fi
  # NAT-SEC2: the Electron fuses of this flavour, set before the ad-hoc signature below (it covers the new bytes).
  if [ "$BUNDLE_ELECTRON" = 1 ]; then
    node "$REPO/scripts/electron-fuses.mjs" write --flavor "$FLAVOR" "$app_dir" || die "could not set the Electron fuses"
  fi

  verify_bundle "$app_dir"
  local _hooks_opt=""
  [ "$BUNDLE_ELECTRON" = 1 ] || _hooks_opt=--allow-no-electron
  node "$REPO/scripts/release-no-test-hooks.mjs" --expect "$FLAVOR" ${_hooks_opt:+"$_hooks_opt"} "$app_dir" ||
    die "release-no-test-hooks failed for the $FLAVOR flavour: $app_dir"
  # NAT-PKG1: the bundle's server, started on its own (a temp HOME, a free port pair), serves every route of
  # scripts/package-manifest.json: Add machine's install scripts and a Kriya Host per os/arch (or their portal
  # fallback), the help, the vendored files. --binaries none: the build doesn't download from the portal.
  # NAT-MACX64: the Intel build, made on an Intel Mac, boots with its own bundled Node.js (22 LTS), as the app runs.
  if [ "$PACKAGE_CHECK" = 1 ] && [ "$INCLUDE_NM" = 1 ]; then
    set --
    if [ "$ARCH" = x64 ] && [ "$HOST_OS" = Darwin ] && [ "$(uname -m)" = x86_64 ] && [ -x "$contents/Resources/node/bin/node" ]; then
      set -- --node "$contents/Resources/node/bin/node"
      note "Package check with the bundled Node.js $("$contents/Resources/node/bin/node" -v)"
    fi
    PC_BUNDLE=--bundle; [ "$BUNDLE_TMUX" != 0 ] || PC_BUNDLE= # NAT-NOTMUX1: check the bundled tmux too
    node "$REPO/scripts/package-check.mjs" --boot "$app_root" --binaries none "$@" ${PC_BUNDLE:+"$PC_BUNDLE"} --out "$OUT_DIR/package-check-$FLAVOR" >/dev/null ||
      die "the package check failed for $app_dir: $OUT_DIR/package-check-$FLAVOR/package-check.md"
    note "Package check: every route of scripts/package-manifest.json served ($OUT_DIR/package-check-$FLAVOR/package-check.md)"
  fi
  # NAT-MACX64: the Intel build's Mach-O files are all x86_64 and built for macOS <= LSMinimumSystemVersion (a
  # --no-electron test build has none of its own to check).
  if [ "$ARCH" = x64 ] && [ "$BUNDLE_ELECTRON" = 1 ]; then
    node "$REPO/scripts/macho-check.mjs" --arch x64 --min "$MIN_MACOS" "$app_dir" ||
      die "the Mach-O check failed for $app_dir (a binary not x86_64, or built for a macOS newer than $MIN_MACOS)"
  fi
  note "Verified bundle: $app_dir"

  # Changing Info.plist and the executable's name breaks Electron's own signature: re-sign ad hoc so Apple silicon runs it.
  if [ "$HOST_OS" = Darwin ] && command -v codesign >/dev/null 2>&1; then
    codesign --force --deep --sign - "$app_dir" >/dev/null 2>&1 || die "ad-hoc codesign of $app_dir failed"
    note "Ad-hoc signed: $app_dir"
  fi

  local dmg_name="${FILE_PREFIX}-${VERSION}-${ARCH}-unsigned.dmg"
  local dmg_path="$OUT_DIR/$dmg_name"
  local tar_name="${FILE_PREFIX}-${VERSION}-${ARCH}-unsigned.app.tar.gz"
  local tar_path="$OUT_DIR/$tar_name"
  local zip_name="Kriya-One-${VERSION}-${ARCH}-unsigned.zip"

  # NAT-UPG3: the .zip the one-line installer and the Update button take (ditto keeps the links, the ad hoc
  # signature and the extended attributes of the bundle); the .dmg stays the plain download.
  if [ "$HOST_OS" = Darwin ] && [ "$MAKE_DMG" = 1 ]; then
    rm -f "$OUT_DIR/$zip_name"
    ditto -c -k --sequesterRsrc --keepParent "$app_dir" "$OUT_DIR/$zip_name"
    say "Created app archive: $OUT_DIR/$zip_name"
  fi

  if [ "$HOST_OS" = Darwin ] && [ "$MAKE_DMG" = 1 ]; then
    command -v hdiutil >/dev/null 2>&1 || die "hdiutil not found on macOS"
    local staging
    staging=$(mktemp -d "${TMPDIR:-/tmp}/kriya-dmg-stage.XXXXXX")
    cp -R "$app_dir" "$staging/$APP_NAME.app"
    ln -s /Applications "$staging/Applications"
    rm -f "$dmg_path"
    # -quiet: fully headless, nothing opens in Finder while building.
    hdiutil create \
      -quiet \
      -volname "$APP_NAME ${VERSION}" \
      -srcfolder "$staging" \
      -ov \
      -format UDZO \
      "$dmg_path" >/dev/null
    rm -rf "$staging"
    say "Created unsigned DMG: $dmg_path"
  else
    if [ "$MAKE_TAR" = 1 ]; then
      tar -C "$OUT_DIR" -czf "$tar_path" "$APP_NAME.app"
      note "Created bundle archive: $tar_path"
    fi
    note ""
    note "Host OS is ${HOST_OS} (hdiutil requires macOS). To create ${dmg_name} on macOS:"
    note "  STAGE=\$(mktemp -d) && cp -R \"${app_dir}\" \"\$STAGE/$APP_NAME.app\" && ln -s /Applications \"\$STAGE/Applications\" && hdiutil create -quiet -volname \"$APP_NAME ${VERSION}\" -srcfolder \"\$STAGE\" -ov -format UDZO \"${dmg_path}\" && rm -rf \"\$STAGE\""
    if [ "$BUNDLE_ELECTRON" = 1 ]; then
      note "NAT-SEC2: the Electron fuses changed Electron Framework's bytes, so its signature no longer matches: on the Mac,"
      note "  codesign --force --deep --sign - \"/Applications/$APP_NAME.app\" before opening it (Apple silicon refuses it otherwise)."
    fi
    note "Or run directly on macOS: bash scripts/package-macos-native.sh --arch ${ARCH} --out \"${OUT_DIR}\""
  fi
  write_sums "$OUT_DIR" "$dmg_name" "$zip_name" "$tar_name"
}

# SHA256SUMS (sha256sum's text format) for the archives this run wrote; none written, no file.
write_sums() {
  local dir="$1"
  shift
  local _f _lines=""
  rm -f "$dir/SHA256SUMS"
  for _f in "$@"; do
    [ -f "$dir/$_f" ] || continue
    _lines="${_lines}$(sha256_file "$dir/$_f")  $_f
"
  done
  [ -n "$_lines" ] || return 0
  printf '%s' "$_lines" >"$dir/SHA256SUMS"
  note "Wrote $dir/SHA256SUMS"
}

main "$@"
