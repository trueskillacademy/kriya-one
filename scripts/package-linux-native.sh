#!/usr/bin/env bash
# NAT-LNX2 · Kriya One desktop app for Linux: an AppImage and a .deb, the same Electron shell as the Mac and Windows
# apps (desktop/: one window, the Local / Remote mode picker, the tray) around the Kriya Native runtime.
# Layout (one folder, /opt/kriya-one in the .deb, the AppImage's root):
#   kriya-one                  the Electron executable (renamed); chrome-sandbox, *.so, *.pak, locales/ next to it
#   resources/app/             the desktop shell (desktop/: main.mjs, lib.mjs, flavor.mjs, kriyadir.mjs, updater.mjs, dictation.mjs, coachwin.mjs, companionwin.mjs, universewin.mjs, shortcut.mjs, appsmac.mjs, appssetup.mjs, preload.cjs, splash.html, icons/)
#   resources/kriya/           the Kriya One server (server/, web/, ... + node_modules) and BUILD_ID
#   resources/node/            standalone Node.js 24 + npm/npx (SHA-256-verified) for the server and workers
#   kriya-one.png              the app icon (512 px)
# Local mode starts the backend with deploy/one/kriya-native.sh (install → a systemd --user unit, enabled: the server
# starts at login; the window is the app). The AppImage copies resources/{kriya,node} to ~/Kriya/app/desktop-<build>
# first (its own mount point changes every run), and adds itself to the app menu (desktop/lib.mjs linuxIntegration).
#
# Usage:
#   bash scripts/package-linux-native.sh [--out DIR] [--version VER] [--arch arm64|x64] [--node-version 24.24.0]
#        [--electron-version 45.7.0] [--no-appimage] [--no-deb] [--no-node-bundle] [--no-node-modules]
#        [--no-package-check]   (NAT-PKG1: scripts/package-check.mjs --boot on the app folder, on by default)
#        [--no-tmux]            (NAT-NOTMUX1: leave out the bundled tmux, resources/kriya/vendor/tmux; test builds only)
# tmux 3.5a is built from pinned sources by scripts/build-tmux.sh. KRIYA_TMUX_BUILD_IMAGE (default ubuntu:22.04 when
# docker runs here, so the binary needs glibc >= 2.34; set it empty to build on this machine's own glibc).
# Writes in --out (default dist/linux-native):
#   Kriya-One-<ver>-linux-<arch>.AppImage, kriya-one_<ver>_<amd64|arm64>.deb, SHA256SUMS-linux-<arch>
#   (the release's SHA256SUMS takes these lines: scripts/release.mjs reads dist/linux-native/).
# Build each architecture on its own machine (arm64 on an arm64 Linux, x64 on an x86-64 one): nothing is emulated.
# Needs: curl, unzip, mksquashfs (squashfs-tools, for the AppImage), dpkg-deb (for the .deb), node 24.
#
# NAT-SEC2: the Electron binary gets the release fuses (scripts/electron-fuses.mjs) and the finished folder is checked
# by scripts/release-no-test-hooks.mjs.
set -euo pipefail
# NAT-LNX3 D2: what the packages carry is 0644 / 0755 whatever the builder's umask (002 made the .desktop and icon 0664).
umask 022

SELF_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
REPO=$(CDPATH='' cd -- "$SELF_DIR/.." && pwd -P)
DEFAULT_NODE_VERSION="24.24.0"
# Electron pin: the official release's SHASUMS256.txt lines for these zips (checked again against SHASUMS256.txt).
DEFAULT_ELECTRON_VERSION="45.7.0"
ELECTRON_SHA256_LINUX_ARM64="34f0aa414768e9703a00dc64fcd9e318ed4a65fa182e4ccac5e6b2e86c1121a8"
ELECTRON_SHA256_LINUX_X64="12d485d751fd7b301898d7186704f8826e639d9d246be12edc7f3bb0090e768d"
# The AppImage runtime (github.com/AppImage/type2-runtime, MIT, release 20251108: static, FUSE 3 or 2, zstd squashfs).
APPIMAGE_RUNTIME_TAG="20251108"
APPIMAGE_RUNTIME_SHA256_AARCH64="00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444"
APPIMAGE_RUNTIME_SHA256_X86_64="2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
note() { printf '%s\n' "$*"; }
die() { printf 'package-linux-native: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; }

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print tolower($1)}'
  else die "need sha256sum or shasum to verify SHA-256"; fi
}

download_url() {
  case "$1" in
    file://*) cp "${1#file://}" "$2" ;;
    *) curl -fsSL --retry 3 "$1" -o "$2.part" && mv "$2.part" "$2" ;;
  esac
}

# fetch_checked URL FILE SHA256: download once into the cache, keep it only when its SHA-256 is the one given.
fetch_checked() {
  if [ ! -f "$2" ]; then download_url "$1" "$2" || die "download failed: $1"; fi
  local actual
  actual=$(sha256_file "$2")
  if [ "$actual" != "$3" ]; then
    rm -f "$2"
    die "SHA-256 mismatch for ${2##*/}: expected $3, got $actual"
  fi
}

bundle_node() {
  local dest="$1" cache="$2"
  local ver="${NODE_VERSION#v}"
  local base="${KRIYA_NODE_DIST_URL:-https://nodejs.org/dist}"
  base="${base%/}/v${ver}"
  local tgz="node-v${ver}-linux-${ARCH}.tar.gz"
  local sums="$cache/SHASUMS256-v${ver}.txt"
  mkdir -p "$cache" "$dest/bin"
  note "Fetching Node.js v${ver} (${tgz}) + SHASUMS256.txt..."
  download_url "$base/SHASUMS256.txt" "$sums" || die "could not fetch Node.js SHASUMS256.txt"
  local want
  want=$(awk -v f="$tgz" '$2 == f || $2 == ("./" f) { print tolower($1); exit }' "$sums")
  [ -n "$want" ] || die "could not find $tgz in SHASUMS256.txt"
  fetch_checked "$base/$tgz" "$cache/$tgz" "$want"
  note "Verified Node.js SHA-256: $want"
  local tmp inner="node-v${ver}-linux-${ARCH}"
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/kriya-linux-node.XXXXXX")
  tar -xzf "$cache/$tgz" -C "$tmp" "$inner/bin" "$inner/lib/node_modules/npm" "$inner/LICENSE"
  cp "$tmp/$inner/bin/node" "$dest/bin/node"
  chmod 0755 "$dest/bin/node"
  mkdir -p "$dest/lib/node_modules"
  cp -R -P "$tmp/$inner/lib/node_modules/npm" "$dest/lib/node_modules/npm"
  for _nb in npm npx; do cp -P "$tmp/$inner/bin/$_nb" "$dest/bin/$_nb"; done
  cp "$tmp/$inner/LICENSE" "$dest/LICENSE"
  rm -rf "$tmp"
}

# The pinned Electron linux zip, checked against the pin AND the release's SHASUMS256.txt, unpacked as the app folder:
# electron → kriya-one, default_app.asar removed.
bundle_electron() {
  local root="$1" cache="$2"
  local ver="${ELECTRON_VERSION#v}"
  local base="${KRIYA_ELECTRON_DIST_URL:-https://github.com/electron/electron/releases/download}"
  base="${base%/}/v${ver}"
  local zip="electron-v${ver}-linux-${ARCH}.zip"
  local sums="$cache/SHASUMS256-electron-v${ver}.txt"
  local pinned=""
  if [ "$ver" = "$DEFAULT_ELECTRON_VERSION" ]; then
    case "$ARCH" in arm64) pinned="$ELECTRON_SHA256_LINUX_ARM64" ;; x64) pinned="$ELECTRON_SHA256_LINUX_X64" ;; esac
  fi
  mkdir -p "$cache"
  note "Fetching Electron v${ver} (${zip}) + SHASUMS256.txt..."
  download_url "$base/SHASUMS256.txt" "$sums" || die "could not fetch Electron SHASUMS256.txt"
  local want
  want=$(awk -v f="$zip" '$2 == f || $2 == ("*" f) { print tolower($1); exit }' "$sums")
  [ -n "$want" ] || die "could not find $zip in Electron SHASUMS256.txt"
  if [ -n "$pinned" ] && [ "$want" != "$pinned" ]; then die "Electron SHASUMS256.txt for $zip ($want) does not match the pinned SHA-256 ($pinned)"; fi
  [ -n "$pinned" ] || note "warning: Electron v${ver} is not the pinned v${DEFAULT_ELECTRON_VERSION}; checking SHASUMS256.txt only"
  fetch_checked "$base/$zip" "$cache/$zip" "$want"
  note "Verified Electron SHA-256: $want"
  rm -rf "$root"
  mkdir -p "$root"
  unzip -q "$cache/$zip" -d "$root"
  [ -x "$root/electron" ] || die "$zip has no electron executable"
  mv "$root/electron" "$root/kriya-one"
  rm -f "$root/resources/default_app.asar"
  mkdir -p "$root/licenses"
  [ ! -f "$root/LICENSE" ] || mv "$root/LICENSE" "$root/licenses/electron-LICENSE"
  [ ! -f "$root/LICENSES.chromium.html" ] || mv "$root/LICENSES.chromium.html" "$root/licenses/LICENSES.chromium.html"
  rm -f "$root/version"
}

# NAT-UPG2 / NAT-PUB1: resources/kriya/BUILD_ID = <version>+<commit>[.dirty].<UTC time> (KRIYA_BUILD_ID to set it).
write_build_id() {
  local id="${KRIYA_BUILD_ID:-}"
  if [ -z "$id" ]; then
    local sha
    sha=$(git -C "$REPO" rev-parse --short=12 HEAD 2>/dev/null || true)
    [ -n "$sha" ] || sha=nogit
    if [ "$sha" != nogit ] && [ -n "$(git -C "$REPO" status --porcelain --untracked-files=no 2>/dev/null | head -n 1)" ]; then sha="$sha.dirty"; fi
    id="${VERSION}+${sha}.$(date -u +%Y%m%dT%H%M%SZ)"
  fi
  printf '%s\n' "$id" >"$1"
}

# The menu entry: the .deb's /usr/share/applications/kriya-one.desktop (Exec given), the AppImage's own copy.
write_desktop_entry() {
  cat >"$1" <<EOF
[Desktop Entry]
Type=Application
Name=Kriya One
GenericName=AI assistant
Comment=Your local AI assistant: chat, canvas, workers and voice
Exec=$2 %U
Icon=kriya-one
Terminal=false
Categories=Utility;
Keywords=AI;assistant;chat;Kriya;
StartupWMClass=kriya-one
StartupNotify=true
X-AppImage-Version=$VERSION
EOF
}

# AppRun: Chromium's sandbox needs unprivileged user namespaces (chrome-sandbox can't be setuid inside an AppImage).
# Where the kernel or AppArmor (Ubuntu 24.04+) refuses them, the window runs with --no-sandbox and says so in the log;
# Kriya's own engine sandbox (bubblewrap) is separate: kriya-native.sh sandbox-setup.
write_apprun() {
  cat >"$1" <<'EOF'
#!/bin/sh
HERE=$(dirname "$(readlink -f "$0")")
export KRIYA_LINUX_PACKAGE=appimage
if [ -z "${KRIYA_CHROMIUM_SANDBOX:-}" ]; then
  if command -v unshare >/dev/null 2>&1 && unshare -Ur true >/dev/null 2>&1; then KRIYA_CHROMIUM_SANDBOX=userns; else KRIYA_CHROMIUM_SANDBOX=off; fi
fi
export KRIYA_CHROMIUM_SANDBOX
if [ "$KRIYA_CHROMIUM_SANDBOX" = off ]; then
  exec "$HERE/kriya-one" --no-sandbox "$@"
fi
exec "$HERE/kriya-one" "$@"
EOF
  chmod 0755 "$1"
}

deb_arch() { case "$ARCH" in arm64) echo arm64 ;; x64) echo amd64 ;; esac; }
appimage_arch() { case "$ARCH" in arm64) echo aarch64 ;; x64) echo x86_64 ;; esac; }
# Debian orders 0.5.1~dev.1 before 0.5.1 (a pre-release); 0.5.1-dev.1 would be read as upstream 0.5.1, revision dev.1.
deb_version() { printf '%s\n' "$VERSION" | sed 's/-/~/'; }

build_deb() {
  local root="$1" out="$2"
  command -v dpkg-deb >/dev/null 2>&1 || die "dpkg-deb not found (apt install dpkg-dev), or pass --no-deb"
  local stage
  stage=$(mktemp -d "${TMPDIR:-/tmp}/kriya-deb.XXXXXX")
  chmod 0755 "$stage" # the package's ./ (mktemp -d makes it 0700)
  mkdir -p "$stage/opt" "$stage/usr/bin" "$stage/usr/share/applications" "$stage/usr/share/icons/hicolor/512x512/apps" "$stage/DEBIAN"
  cp -a "$root" "$stage/opt/kriya-one"
  ln -s /opt/kriya-one/kriya-one "$stage/usr/bin/kriya-one"
  write_desktop_entry "$stage/usr/share/applications/kriya-one.desktop" /opt/kriya-one/kriya-one
  sed -i '/^X-AppImage-Version=/d' "$stage/usr/share/applications/kriya-one.desktop"
  cp "$REPO/desktop/icons/icon.png" "$stage/usr/share/icons/hicolor/512x512/apps/kriya-one.png"
  chmod 0644 "$stage/usr/share/applications/kriya-one.desktop" "$stage/usr/share/icons/hicolor/512x512/apps/kriya-one.png"
  local size
  size=$(du -sk "$stage/opt" "$stage/usr" | awk '{s += $1} END {print s}')
  cat >"$stage/DEBIAN/control" <<EOF
Package: kriya-one
Version: $(deb_version)
Section: utils
Priority: optional
Architecture: $(deb_arch)
Installed-Size: $size
Maintainer: Kriya One maintainers <https://github.com/trueskillacademy/kriya-one/issues>
Homepage: https://getkriya.in
Depends: libgtk-3-0t64 | libgtk-3-0, libnss3, libgbm1, libasound2t64 | libasound2, libxss1, libxtst6, libnotify4, xdg-utils, ca-certificates
Recommends: bubblewrap, curl
Description: Kriya One: your local AI assistant (desktop app)
 Kriya One is a free, open-source assistant that runs on this computer: chat and
 canvas, workers, host workers and voice, on the AI tools you already use.
 The desktop app opens its own window, starts Kriya's background service (a
 systemd user unit, so it runs at login) or connects to a Kriya server on
 another computer (the Local / Remote choice at first start).
EOF
  write_deb_maintainer_scripts "$stage"
  rm -f "$out"
  dpkg-deb --root-owner-group -Zxz --build "$stage" "$out" >/dev/null || { rm -rf "$stage"; die "dpkg-deb failed"; }
  rm -rf "$stage"
  say "Created .deb: $out"
}

# The .deb's maintainer scripts, in <stage>/DEBIAN.
write_deb_maintainer_scripts() {
  local stage="$1"
  # postinst: Chromium's setuid sandbox helper (the fallback when user namespaces are refused), and on Ubuntu 24.04+
  # an AppArmor profile that lets only this program create user namespaces (the way Ubuntu ships one per browser).
  cat >"$stage/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = configure ]; then
  chown root:root /opt/kriya-one/chrome-sandbox 2>/dev/null || true
  chmod 4755 /opt/kriya-one/chrome-sandbox 2>/dev/null || true
  if [ -d /etc/apparmor.d ] && [ -f /etc/apparmor.d/abi/4.0 ]; then
    cat >/etc/apparmor.d/kriya-one <<'PROFILE'
# Kriya One desktop app (the .deb's postinst writes this file; removing the package removes it).
abi <abi/4.0>,
include <tunables/global>

profile kriya-one /opt/kriya-one/kriya-one flags=(unconfined) {
  userns,

  include if exists <local/kriya-one>
}
PROFILE
    if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
      apparmor_parser -r -T -W /etc/apparmor.d/kriya-one >/dev/null 2>&1 || true
    fi
  fi
  # NAT-LNX1b: Kriya's own sandbox (bubblewrap) on Ubuntu 24.04+: the same one-time step the setup page shows
  # (sudo sh …/kriya-native.sh sandbox-enable), done here because installing the package already runs as root.
  # It allows only Kriya's root-owned bwrap copy; nothing else is opened. Not removed with the package: a Kriya
  # installed with the one-line installer uses the same copy (sandbox-disable removes it).
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && [ -x /usr/bin/bwrap ]; then
    sh /opt/kriya-one/resources/kriya/deploy/one/kriya-native.sh sandbox-enable ||
      echo "Kriya One: its sandbox needs one more step: sudo sh /opt/kriya-one/resources/kriya/deploy/one/kriya-native.sh sandbox-enable" >&2
  fi
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
fi
exit 0
EOF
  # NAT-D1: prerm (remove) stops and disables every user's systemd unit of this package (scripts/deb-user-units.sh);
  # postrm purge runs it once more (it is idempotent). The unit files and the data in ~/Kriya stay.
  { printf '#!/bin/sh\nset -e\n'; cat "$REPO/scripts/deb-user-units.sh"; cat <<'EOF'; } >"$stage/DEBIAN/prerm"
if [ "$1" = remove ]; then
  kriya_deb_user_units || true
fi
exit 0
EOF
  { printf '#!/bin/sh\nset -e\n'; cat "$REPO/scripts/deb-user-units.sh"; cat <<'EOF'; } >"$stage/DEBIAN/postrm"
if [ "$1" = remove ] || [ "$1" = purge ]; then
  if [ -f /etc/apparmor.d/kriya-one ]; then
    if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
      apparmor_parser -R /etc/apparmor.d/kriya-one >/dev/null 2>&1 || true
    fi
    rm -f /etc/apparmor.d/kriya-one
  fi
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
fi
if [ "$1" = purge ]; then
  kriya_deb_user_units || true
fi
exit 0
EOF
  chmod 0755 "$stage/DEBIAN/postinst" "$stage/DEBIAN/prerm" "$stage/DEBIAN/postrm"
}

build_appimage() {
  local root="$1" out="$2" cache="$3"
  command -v mksquashfs >/dev/null 2>&1 || die "mksquashfs not found (apt install squashfs-tools), or pass --no-appimage"
  local a want
  a=$(appimage_arch)
  case "$a" in aarch64) want="$APPIMAGE_RUNTIME_SHA256_AARCH64" ;; x86_64) want="$APPIMAGE_RUNTIME_SHA256_X86_64" ;; esac
  local rt="$cache/appimage-runtime-$APPIMAGE_RUNTIME_TAG-$a"
  local rt_base="${KRIYA_APPIMAGE_RUNTIME_URL:-https://github.com/AppImage/type2-runtime/releases/download}"
  fetch_checked "${rt_base%/}/$APPIMAGE_RUNTIME_TAG/runtime-$a" "$rt" "$want"
  note "Verified AppImage runtime ($APPIMAGE_RUNTIME_TAG, $a) SHA-256: $want"
  local appdir
  appdir=$(mktemp -d "${TMPDIR:-/tmp}/kriya-appdir.XXXXXX")
  cp -a "$root/." "$appdir/"
  write_apprun "$appdir/AppRun"
  write_desktop_entry "$appdir/kriya-one.desktop" kriya-one
  cp "$REPO/desktop/icons/icon.png" "$appdir/kriya-one.png"
  ln -s kriya-one.png "$appdir/.DirIcon"
  mkdir -p "$appdir/usr/share/icons/hicolor/512x512/apps"
  cp "$REPO/desktop/icons/icon.png" "$appdir/usr/share/icons/hicolor/512x512/apps/kriya-one.png"
  chmod 0644 "$appdir/kriya-one.desktop" "$appdir/kriya-one.png" "$appdir/usr/share/icons/hicolor/512x512/apps/kriya-one.png"
  local sq="$appdir.squashfs"
  rm -f "$sq"
  mksquashfs "$appdir" "$sq" -root-owned -noappend -comp zstd -Xcompression-level 19 -b 1M -quiet >/dev/null ||
    { rm -rf "$appdir" "$sq"; die "mksquashfs failed"; }
  cat "$rt" "$sq" >"$out.tmp"
  chmod 0755 "$out.tmp"
  mv -f "$out.tmp" "$out"
  rm -rf "$appdir" "$sq"
  say "Created AppImage: $out"
}

verify_root() {
  local root="$1"
  for _req in \
    kriya-one kriya-one.png resources/app/package.json resources/app/main.mjs resources/app/lib.mjs \
    resources/app/flavor.mjs resources/app/kriyadir.mjs resources/app/updater.mjs resources/app/dictation.mjs resources/app/preload.cjs resources/app/splash.html resources/app/welcome.html resources/app/coachwin.mjs resources/app/companionwin.mjs resources/app/universewin.mjs resources/app/shortcut.mjs resources/app/appsmac.mjs resources/app/appssetup.mjs \
    resources/app/icons/icon.png resources/kriya/server/main.ts resources/kriya/server/nativeguard.ts \
    resources/kriya/bin/kriya-native-shell.mjs resources/kriya/bin/guard-shell/bash resources/kriya/bin/kriya-cli/kriya resources/kriya/bin/kriya-cli/kriya-tool resources/kriya/scripts/native-start.mjs \
    resources/kriya/deploy/one/kriya-native.sh resources/kriya/host/install/install.sh resources/kriya/package.json resources/kriya/VERSION \
    resources/kriya/BUILD_ID; do
    [ -e "$root/$_req" ] || die "verification failed: missing $_req"
  done
  [ -x "$root/kriya-one" ] || die "verification failed: kriya-one is not executable"
  # NAT-SEC4: engines run it as their shell (SHELL / CLAUDE_CODE_SHELL); not executable = commands outside the guard.
  [ -x "$root/resources/kriya/bin/guard-shell/bash" ] || die "verification failed: bin/guard-shell/bash is not executable"
  [ -x "$root/resources/kriya/bin/kriya-cli/kriya" ] || die "verification failed: bin/kriya-cli/kriya is not executable"
  [ -x "$root/resources/kriya/bin/kriya-cli/kriya-tool" ] || die "verification failed: bin/kriya-cli/kriya-tool is not executable"
  [ ! -e "$root/resources/default_app.asar" ] || die "verification failed: Electron default_app.asar must be removed"
  if [ "$BUNDLE_NODE" = 1 ]; then
    [ -x "$root/resources/node/bin/node" ] || die "verification failed: missing resources/node/bin/node"
    [ -d "$root/resources/node/lib/node_modules/npm" ] || die "verification failed: missing bundled npm"
  fi
  # V2 core size gate: native voice engines are downloaded on demand, never bundled.
  [ ! -d "$root/resources/kriya/node_modules/onnxruntime-node" ] || die "verification failed: onnxruntime-node must not be bundled"
  # NAT-NOTMUX1: the bundled tmux, and it runs here.
  if [ "$BUNDLE_TMUX" = 1 ]; then
    [ -x "$root/resources/kriya/vendor/tmux/bin/tmux" ] || die "verification failed: missing resources/kriya/vendor/tmux/bin/tmux"
    [ -d "$root/resources/kriya/vendor/tmux/share/terminfo" ] || die "verification failed: missing the bundled terminfo"
    "$root/resources/kriya/vendor/tmux/bin/tmux" -V >/dev/null 2>&1 || die "verification failed: the bundled tmux does not run"
  fi
  # NAT-TOOLS2: bundled uv, relocatable CPython, and portable Git (unmodified Git 2.56.1 + licences).
  if [ "$BUNDLE_PROGTOOLS" = 1 ]; then
    local _pt="$root/resources/kriya/vendor/progtools"
    for _p in uv/bin/uv python/bin/python3 git/shim/git git/bin/git VERSION licenses/SOURCE.txt licenses/git-LICENSE.txt licenses/python-LICENSE.txt licenses/uv-LICENSE.txt; do
      [ -e "$_pt/$_p" ] || die "verification failed: missing bundled programming tool file vendor/progtools/$_p"
    done
    [ -x "$_pt/uv/bin/uv" ] || die "verification failed: vendor/progtools/uv/bin/uv is not executable"
    [ -x "$_pt/python/bin/python3" ] || die "verification failed: vendor/progtools/python/bin/python3 is not executable"
    [ -x "$_pt/git/shim/git" ] || die "verification failed: vendor/progtools/git/shim/git is not executable"
  fi
  if grep -q . <<<"$(find "$root" \( -name 'audiocpp_server' -o -name 'libonnxruntime*.so*' \) 2>/dev/null)"; then
    die "verification failed: a native voice binary must not be bundled"
  fi
}

main() {
  OUT_DIR="$REPO/dist/linux-native"
  VERSION=$(tr -d ' \t\r\n' <"$REPO/VERSION")
  case "$(uname -m)" in aarch64|arm64) ARCH=arm64 ;; *) ARCH=x64 ;; esac
  NODE_VERSION="${KRIYA_NODE_VERSION:-$DEFAULT_NODE_VERSION}"
  ELECTRON_VERSION="${KRIYA_ELECTRON_VERSION:-$DEFAULT_ELECTRON_VERSION}"
  BUNDLE_NODE=1 INCLUDE_NM=1 MAKE_APPIMAGE=1 MAKE_DEB=1 PACKAGE_CHECK=1 BUNDLE_TMUX=1 BUNDLE_PROGTOOLS=auto
  while [ $# -gt 0 ]; do
    case "$1" in --*=*) _o="$1"; shift; set -- "${_o%%=*}" "${_o#*=}" "$@" ;; esac
    case "$1" in
      --out) [ $# -ge 2 ] || die "--out needs a directory"; OUT_DIR="$2"; shift 2 ;;
      --version) [ $# -ge 2 ] || die "--version needs a value"; VERSION="$2"; shift 2 ;;
      --arch) [ $# -ge 2 ] || die "--arch needs arm64 or x64"; ARCH="$2"; shift 2 ;;
      --node-version) [ $# -ge 2 ] || die "--node-version needs a value"; NODE_VERSION="$2"; shift 2 ;;
      --electron-version) [ $# -ge 2 ] || die "--electron-version needs a value"; ELECTRON_VERSION="$2"; shift 2 ;;
      --no-appimage) MAKE_APPIMAGE=0; shift ;;
      --no-deb) MAKE_DEB=0; shift ;;
      --no-node-bundle) BUNDLE_NODE=0; shift ;;
      --no-node-modules) INCLUDE_NM=0; shift ;;
      --no-package-check) PACKAGE_CHECK=0; shift ;;
      --no-tmux) BUNDLE_TMUX=0; shift ;;
      --no-progtools) BUNDLE_PROGTOOLS=0; shift ;;
      --progtools) BUNDLE_PROGTOOLS=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown option '$1' (run with --help)" ;;
    esac
  done
  case "$ARCH" in arm64|x64) ;; *) die "unsupported --arch '$ARCH' (use arm64 or x64)" ;; esac
  grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' <<<"$VERSION" || die "VERSION is not X.Y.Z[-pre]: $VERSION"
  # Electron and Node are native code: an x64 build on an arm64 machine (or the reverse) is never emulated here.
  case "$(uname -m):$ARCH" in
    aarch64:arm64|arm64:arm64|x86_64:x64|amd64:x64) ;;
    *) [ "${KRIYA_ALLOW_CROSS_ARCH:-0}" = 1 ] || die "this machine is $(uname -m): build --arch $ARCH on a matching Linux machine (KRIYA_ALLOW_CROSS_ARCH=1 to package anyway, untested)" ;;
  esac

  mkdir -p "$OUT_DIR"
  OUT_DIR=$(CDPATH='' cd -- "$OUT_DIR" && pwd -P)
  local cache="${KRIYA_PACKAGE_CACHE:-$OUT_DIR/.cache}"
  local root="$OUT_DIR/kriya-one-linux-$ARCH"
  say "Building the Kriya One desktop app for Linux (v${VERSION}, ${ARCH}) in ${OUT_DIR}"

  bundle_electron "$root" "$cache"
  local shell_root="$root/resources/app" app_root="$root/resources/kriya"
  mkdir -p "$shell_root" "$app_root/scripts" "$app_root/deploy/one"
  for _f in main.mjs lib.mjs flavor.mjs kriyadir.mjs updater.mjs dictation.mjs preload.cjs splash.html welcome.html companionwin.mjs universewin.mjs shortcut.mjs appsmac.mjs appssetup.mjs coachwin.mjs; do cp "$REPO/desktop/$_f" "$shell_root/$_f"; done
  cp -R "$REPO/desktop/icons" "$shell_root/icons"
  # package.json: the version from VERSION; "name" kriya-one is the window's WM_CLASS (StartupWMClass in the .desktop).
  node -e '
    const fs = require("node:fs");
    const [src, dst, version] = process.argv.slice(1);
    const pkg = JSON.parse(fs.readFileSync(src, "utf8"));
    pkg.version = version;
    pkg.name = "kriya-one";
    pkg.desktopName = "kriya-one.desktop";
    fs.writeFileSync(dst, JSON.stringify(pkg, null, 2) + "\n");
  ' "$REPO/desktop/package.json" "$shell_root/package.json" "$VERSION"
  cp "$REPO/desktop/icons/icon.png" "$root/kriya-one.png"

  for _dir in server web bin tools brands templates; do
    [ -d "$REPO/$_dir" ] || continue
    cp -R "$REPO/$_dir" "$app_root/$_dir"
  done
  rm -rf "$app_root"/tools/*/state
  for _f in package.json package-lock.json VERSION LICENSE NOTICE THIRD_PARTY_LICENSES.md README.md; do
    [ ! -f "$REPO/$_f" ] || cp "$REPO/$_f" "$app_root/$_f"
  done
  write_build_id "$app_root/BUILD_ID"
  cp "$REPO/scripts/native-start.mjs" "$REPO/scripts/native-e2e-harness.mjs" "$app_root/scripts/"
  cp "$REPO/deploy/one/kriya-native.sh" "$app_root/deploy/one/kriya-native.sh"
  # NAT-PKG1: Settings → Machines → Add machine serves host/install/install.sh and .ps1 from the app (server/hosts/config.ts
  # hostScripts); without them /host/install.sh answers 500 (as 0.5.0's Mac and Windows bundles did).
  mkdir -p "$app_root/host"
  cp -R "$REPO/host/install" "$app_root/host/install"
  chmod 0755 "$app_root/bin/kriya-native-shell.mjs" "$app_root/bin/guard-shell/bash" "$app_root/bin/kriya-cli/kriya" "$app_root/bin/kriya-cli/kriya-tool" "$app_root/scripts/native-start.mjs" "$app_root/deploy/one/kriya-native.sh"
  [ ! -f "$app_root/bin/upa" ] || chmod 0755 "$app_root/bin/upa"

  if [ "$INCLUDE_NM" = 1 ]; then
    [ -d "$REPO/node_modules" ] || die "no node_modules in $REPO: run npm ci first (or --no-node-modules for a test build)"
    # The runtime packages only: what package-lock.json marks "dev" stays out (as the Windows packager's --omit=dev).
    local dev_pkgs
    dev_pkgs=$(node -e '
      const l = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      for (const [k, v] of Object.entries(l.packages || {})) if (k.startsWith("node_modules/") && v.dev) console.log(k.slice("node_modules/".length));
    ' "$REPO/package-lock.json") || die "could not read the dev-only packages from package-lock.json"
    note "Bundling runtime node_modules (without: $(printf '%s' "$dev_pkgs" | tr '\n' ' '))..."
    mkdir -p "$app_root/node_modules"
    local nm_real
    nm_real=$(CDPATH='' cd -- "$REPO/node_modules" && pwd -P)
    set -- --exclude='./.cache' --exclude='./typescript' --exclude='./@types'
    local _p
    while IFS= read -r _p; do [ -z "$_p" ] || set -- "$@" --exclude="./$_p"; done <<EOF
$dev_pkgs
EOF
    tar -C "$nm_real" "$@" -cf - . | tar -C "$app_root/node_modules" -xf -
    [ ! -d "$app_root/node_modules/.bin" ] || find "$app_root/node_modules/.bin" -type l ! -exec test -e {} \; -delete
  fi

  if [ "$BUNDLE_PROGTOOLS" = auto ]; then
    if [ "$BUNDLE_NODE" = 1 ]; then BUNDLE_PROGTOOLS=1; else BUNDLE_PROGTOOLS=0; fi
  fi

  [ "$BUNDLE_NODE" = 0 ] || bundle_node "$root/resources/node" "$cache"
  # NAT-TOOLS2: bundle pinned, SHA-256-verified uv, relocatable CPython and portable Git into vendor/progtools.
  if [ "$BUNDLE_PROGTOOLS" = 1 ]; then
    node "$REPO/scripts/bundle-progtools.mjs" --platform linux --arch "$ARCH" --out "$app_root/vendor/progtools" --cache "$cache/progtools" || die "could not bundle programming tools (uv/Python/Git)"
  fi
  # NAT-NOTMUX1: tmux for the sessions (server/sessionhost.ts prefers it to a system tmux; first on the service PATH).
  if [ "$BUNDLE_TMUX" = 1 ]; then
    if [ -z "${KRIYA_TMUX_BUILD_IMAGE+set}" ] && command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
      export KRIYA_TMUX_BUILD_IMAGE=ubuntu:22.04
    fi
    [ -n "${KRIYA_TMUX_BUILD_IMAGE:-}" ] || note "warning: building tmux on this machine's glibc ($(ldd --version 2>/dev/null | awk 'NR==1{print $NF}')): it won't run on an older distribution (set KRIYA_TMUX_BUILD_IMAGE=ubuntu:22.04 with docker)"
    bash "$REPO/scripts/build-tmux.sh" "$app_root/vendor/tmux" --cache "$cache/tmux" || die "could not build the bundled tmux"
  fi

  node "$REPO/scripts/electron-fuses.mjs" write --flavor release "$root" || die "could not set the Electron fuses"
  verify_root "$root"
  node "$REPO/scripts/release-no-test-hooks.mjs" "$root" || die "release-no-test-hooks failed: $root"
  note "Verified app folder: $root"
  # NAT-PKG1: start the packaged app on its own and ask for every route of scripts/package-manifest.json.
  if [ "$PACKAGE_CHECK" = 1 ] && [ "$INCLUDE_NM" = 1 ]; then
    local pk_node=node
    [ ! -x "$root/resources/node/bin/node" ] || pk_node="$root/resources/node/bin/node"
    PC_BUNDLE=--bundle; [ "$BUNDLE_TMUX" != 0 ] || PC_BUNDLE= # NAT-NOTMUX1: check the bundled tmux too
    node "$REPO/scripts/package-check.mjs" --boot "$root/resources/kriya" --node "$pk_node" --binaries none ${PC_BUNDLE:+"$PC_BUNDLE"} --out "$OUT_DIR/package-check-linux-$ARCH" >/dev/null ||
      die "the package check failed for $root: $OUT_DIR/package-check-linux-$ARCH/package-check.md"
    note "Package check: every route of scripts/package-manifest.json served ($OUT_DIR/package-check-linux-$ARCH/package-check.md)"
  fi

  local appimage="$OUT_DIR/Kriya-One-${VERSION}-linux-${ARCH}.AppImage"
  local deb
  deb="$OUT_DIR/kriya-one_${VERSION}_$(deb_arch).deb"
  [ "$MAKE_APPIMAGE" = 0 ] || build_appimage "$root" "$appimage" "$cache"
  [ "$MAKE_DEB" = 0 ] || build_deb "$root" "$deb"

  local sums="$OUT_DIR/SHA256SUMS-linux-$ARCH"
  : >"$sums"
  for _a in "$appimage" "$deb"; do
    [ -f "$_a" ] || continue
    printf '%s  %s\n' "$(sha256_file "$_a")" "${_a##*/}" >>"$sums"
  done
  [ ! -s "$sums" ] || { note "SHA-256 ($sums):"; cat "$sums"; }
}

main "$@"
