#!/usr/bin/env bash
# NAT-NOTMUX1 · build the tmux Kriya One bundles with its Mac and Linux apps (most Macs and many Linux desktops have no
# tmux; without it Claude Code had no terminal and the chat said "session not ready (exited)").
# Pinned, SHA-256-checked sources, built here for THIS machine's OS and architecture (nothing is cross-compiled):
#   tmux 3.5a (ISC), libevent 2.1.12-stable (BSD-3-Clause), ncurses 6.5 (MIT-style X11), utf8proc 2.9.0 (MIT, macOS).
# libevent, ncurses (and utf8proc) are linked statically: the binary needs only the C library (glibc on Linux,
# libSystem on macOS). Writes DEST (the app's resources/kriya/vendor/tmux):
#   bin/tmux                  the program (server/sessionhost.ts resolveTmux prefers it to a system tmux)
#   share/terminfo/           the terminal descriptions tmux and its panes use (TERMINFO_DIRS, set by Kriya)
#   licenses/                 the four licences, VERSION (what was built, from which sources)
#
# Usage: bash scripts/build-tmux.sh DEST [--cache DIR] [--jobs N]
#   macOS: MACOSX_DEPLOYMENT_TARGET (default 13.0 on arm64, 12.0 on x86_64) is the oldest macOS it runs on.
#   KRIYA_TMUX_SRC_URL=<base> fetches the four tarballs from a mirror (file:// works) instead of upstream.
# The result is cached in --cache (keyed by OS, arch, deployment target and the pins): a second build copies it.
set -euo pipefail

TMUX_VERSION="3.5a"
TMUX_SHA256="16216bd0877170dfcc64157085ba9013610b12b082548c7c9542cc0103198951"
LIBEVENT_VERSION="2.1.12-stable"
LIBEVENT_SHA256="92e6de1be9ec176428fd2367677e61ceffc2ee1cb119035037a27d346b0403bb"
NCURSES_VERSION="6.5"
NCURSES_SHA256="136d91bc269a9a5785e5f9e980bc76ab57428f604ce3e5a5a90cebc767971cc6"
UTF8PROC_VERSION="2.9.0"
UTF8PROC_SHA256="bd215d04313b5bc42c1abedbcb0a6574667e31acee1085543a232204e36384c4"
# The terminal types bundled: tmux's own, what panes and clients commonly report, and safe fallbacks.
TERMINFO_ENTRIES="tmux,tmux-256color,screen,screen-256color,xterm,xterm-256color,xterm-color,xterm-direct,vt100,vt220,ansi,dumb,linux,rxvt-unicode-256color,alacritty,xterm-kitty"

die() { printf 'build-tmux: %s\n' "$*" >&2; exit 1; }
note() { printf '%s\n' "$*"; }

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print tolower($1)}'
  else die "need sha256sum or shasum"; fi
}

fetch_checked() { # URL FILE SHA256
  if [ ! -f "$2" ]; then
    case "$1" in
      file://*) cp "${1#file://}" "$2.part" ;;
      *) curl -fsSL --retry 3 "$1" -o "$2.part" ;;
    esac || die "download failed: $1"
    mv "$2.part" "$2"
  fi
  local got
  got=$(sha256_file "$2")
  [ "$got" = "$3" ] || { rm -f "$2"; die "SHA-256 mismatch for ${2##*/}: expected $3, got $got"; }
}

DEST="${1:-}"
[ -n "$DEST" ] || die "usage: build-tmux.sh DEST [--cache DIR] [--jobs N]"
shift
CACHE="${TMPDIR:-/tmp}/kriya-tmux-cache"
JOBS=$( (command -v nproc >/dev/null && nproc) || sysctl -n hw.ncpu 2>/dev/null || echo 4)
while [ $# -gt 0 ]; do
  case "$1" in
    --cache) CACHE="$2"; shift 2 ;;
    --jobs) JOBS="$2"; shift 2 ;;
    *) die "unknown option $1" ;;
  esac
done
[ "$JOBS" -le 8 ] 2>/dev/null || JOBS=8

OS=$(uname -s)
ARCH=$(uname -m)
case "$OS" in
  Darwin)
    case "$ARCH" in arm64) : "${MACOSX_DEPLOYMENT_TARGET:=13.0}" ;; *) : "${MACOSX_DEPLOYMENT_TARGET:=12.0}" ;; esac
    export MACOSX_DEPLOYMENT_TARGET
    TARGET_FLAGS="-mmacosx-version-min=$MACOSX_DEPLOYMENT_TARGET"
    # macOS keeps its terminfo in /usr/share/terminfo; Linux distributions in these (Debian: /lib, Fedora: /usr/share).
    SYS_TERMINFO="/usr/share/terminfo"
    KEY="darwin-$ARCH-$MACOSX_DEPLOYMENT_TARGET"
    ;;
  Linux)
    TARGET_FLAGS=""
    SYS_TERMINFO="/etc/terminfo:/lib/terminfo:/usr/share/terminfo:/usr/lib/terminfo"
    KEY="linux-$ARCH-glibc$(ldd --version 2>/dev/null | awk 'NR==1{print $NF}')"
    ;;
  *) die "unsupported OS $OS (tmux is bundled for macOS and Linux only)" ;;
esac
KEY="$KEY-tmux$TMUX_VERSION-ev$LIBEVENT_VERSION-nc$NCURSES_VERSION-u$UTF8PROC_VERSION"

mkdir -p "$CACHE"
CACHE=$(CDPATH='' cd -- "$CACHE" && pwd -P)

# Linux: the binary needs the glibc it was built against or newer. KRIYA_TMUX_BUILD_IMAGE=ubuntu:22.04 (glibc 2.35)
# builds it in that container (docker), so it runs on every distribution the app supports; without it the build
# machine's glibc is the floor (Ubuntu 24.04: 2.38), and Kriya falls back to a system tmux where it can't run.
if [ "$OS" = Linux ] && [ -n "${KRIYA_TMUX_BUILD_IMAGE:-}" ] && [ -z "${KRIYA_TMUX_IN_CONTAINER:-}" ]; then
  command -v docker >/dev/null 2>&1 || die "KRIYA_TMUX_BUILD_IMAGE is set but docker is not installed"
  img_key=$(printf '%s' "$KRIYA_TMUX_BUILD_IMAGE" | tr -c 'A-Za-z0-9._-' '_')
  CBUILT="$CACHE/built-$KEY-$img_key"
  if [ ! -x "$CBUILT/bin/tmux" ]; then
    self_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
    note "Building in a $KRIYA_TMUX_BUILD_IMAGE container (docker)..."
    docker run --rm -v "$self_dir:/kriya-scripts:ro" -v "$CACHE:/cache" -e KRIYA_TMUX_IN_CONTAINER=1 \
      -e KRIYA_TMUX_SRC_URL="${KRIYA_TMUX_SRC_URL:-}" "$KRIYA_TMUX_BUILD_IMAGE" sh -c "
        set -e
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends gcc libc6-dev make pkg-config bison curl ca-certificates >/dev/null
        bash /kriya-scripts/build-tmux.sh /cache/.container-out --cache /cache --jobs $JOBS
        rm -rf '/cache/built-$KEY-$img_key' && mv /cache/.container-out '/cache/built-$KEY-$img_key'
        chown -R $(id -u):$(id -g) /cache" || die "the container build failed ($KRIYA_TMUX_BUILD_IMAGE)"
  fi
  BUILT="$CBUILT"
else
  BUILT="$CACHE/built-$KEY"
fi

if [ ! -x "$BUILT/bin/tmux" ]; then
  base="${KRIYA_TMUX_SRC_URL:-}"
  base="${base%/}"
  src() { if [ -n "$base" ]; then printf '%s/%s\n' "$base" "$2"; else printf '%s\n' "$1"; fi; }
  fetch_checked "$(src "https://github.com/tmux/tmux/releases/download/$TMUX_VERSION/tmux-$TMUX_VERSION.tar.gz" "tmux-$TMUX_VERSION.tar.gz")" "$CACHE/tmux-$TMUX_VERSION.tar.gz" "$TMUX_SHA256"
  fetch_checked "$(src "https://github.com/libevent/libevent/releases/download/release-$LIBEVENT_VERSION/libevent-$LIBEVENT_VERSION.tar.gz" "libevent-$LIBEVENT_VERSION.tar.gz")" "$CACHE/libevent-$LIBEVENT_VERSION.tar.gz" "$LIBEVENT_SHA256"
  fetch_checked "$(src "https://ftp.gnu.org/gnu/ncurses/ncurses-$NCURSES_VERSION.tar.gz" "ncurses-$NCURSES_VERSION.tar.gz")" "$CACHE/ncurses-$NCURSES_VERSION.tar.gz" "$NCURSES_SHA256"
  [ "$OS" != Darwin ] || fetch_checked "$(src "https://github.com/JuliaStrings/utf8proc/releases/download/v$UTF8PROC_VERSION/utf8proc-$UTF8PROC_VERSION.tar.gz" "utf8proc-$UTF8PROC_VERSION.tar.gz")" "$CACHE/utf8proc-$UTF8PROC_VERSION.tar.gz" "$UTF8PROC_SHA256"
  note "Verified tmux $TMUX_VERSION, libevent $LIBEVENT_VERSION, ncurses $NCURSES_VERSION$([ "$OS" != Darwin ] || printf ', utf8proc %s' "$UTF8PROC_VERSION") (SHA-256 pinned)"

  WORK=$(mktemp -d "${TMPDIR:-/tmp}/kriya-tmux-build.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT
  DEPS="$WORK/deps"
  STAGE="$WORK/stage"
  mkdir -p "$DEPS" "$STAGE/bin" "$STAGE/share/terminfo" "$STAGE/licenses"
  for t in tmux-$TMUX_VERSION libevent-$LIBEVENT_VERSION ncurses-$NCURSES_VERSION; do tar -xzf "$CACHE/$t.tar.gz" -C "$WORK"; done
  [ "$OS" != Darwin ] || tar -xzf "$CACHE/utf8proc-$UTF8PROC_VERSION.tar.gz" -C "$WORK"
  export CFLAGS="-O2 -fPIC $TARGET_FLAGS"
  export LDFLAGS="$TARGET_FLAGS"
  LOG="$WORK/build.log"
  step() { note "  $1"; shift; "$@" >>"$LOG" 2>&1 || { tail -n 60 "$LOG" >&2; die "build step failed: $*"; }; }

  note "Building libevent $LIBEVENT_VERSION (static)..."
  ( cd "$WORK/libevent-$LIBEVENT_VERSION"
    step configure ./configure --prefix="$DEPS" --enable-static --disable-shared --disable-openssl --disable-samples \
      --disable-libevent-regress --disable-debug-mode --disable-dependency-tracking
    step make make -j"$JOBS"
    step install make install )

  note "Building ncurses $NCURSES_VERSION (static, wide characters)..."
  ( cd "$WORK/ncurses-$NCURSES_VERSION"
    step configure ./configure --prefix="$DEPS" --without-shared --without-debug --without-ada --without-cxx \
      --without-cxx-binding --without-manpages --without-tests --enable-widec --disable-db-install \
      --enable-pc-files --with-pkg-config-libdir="$DEPS/lib/pkgconfig" \
      --with-default-terminfo-dir=/usr/share/terminfo --with-terminfo-dirs="$SYS_TERMINFO"
    step make make -j"$JOBS"
    step install make install.libs install.includes
    # The terminfo subset, compiled by the tic just built (the database format this ncurses reads).
    step terminfo ./progs/tic -x -o "$STAGE/share/terminfo" -e "$TERMINFO_ENTRIES" misc/terminfo.src )

  TMUX_EXTRA=""
  if [ "$OS" = Darwin ]; then
    note "Building utf8proc $UTF8PROC_VERSION (static)..."
    ( cd "$WORK/utf8proc-$UTF8PROC_VERSION"
      step make make -j"$JOBS" libutf8proc.a CFLAGS="$CFLAGS"
      mkdir -p "$DEPS/include" "$DEPS/lib"
      cp utf8proc.h "$DEPS/include/"
      cp libutf8proc.a "$DEPS/lib/" )
    TMUX_EXTRA="--enable-utf8proc"
    export LIBUTF8PROC_CFLAGS="-I$DEPS/include" LIBUTF8PROC_LIBS="$DEPS/lib/libutf8proc.a"
  fi

  note "Building tmux $TMUX_VERSION..."
  ( cd "$WORK/tmux-$TMUX_VERSION"
    # Only our own .pc files: a system libtinfo or libevent must never be picked up.
    export PKG_CONFIG_LIBDIR="$DEPS/lib/pkgconfig" PKG_CONFIG_PATH=""
    export CPPFLAGS="-I$DEPS/include -I$DEPS/include/ncursesw"
    export LDFLAGS="$LDFLAGS -L$DEPS/lib"
    # Without pkg-config (a Mac has none) configure would take the system's ncurses: name ours.
    command -v "${PKG_CONFIG:-pkg-config}" >/dev/null 2>&1 ||
      export LIBNCURSESW_CFLAGS="-I$DEPS/include -I$DEPS/include/ncursesw" LIBNCURSESW_LIBS="-L$DEPS/lib -lncursesw"
    # shellcheck disable=SC2086
    step configure ./configure --prefix=/opt/kriya-tmux --disable-dependency-tracking $TMUX_EXTRA
    step make make -j"$JOBS"
    cp tmux "$STAGE/bin/tmux" )
  strip "$STAGE/bin/tmux" 2>/dev/null || true
  # Apple silicon runs only signed code: strip drops the linker's ad-hoc signature, so sign it again (ad hoc).
  [ "$OS" != Darwin ] || codesign --force --sign - "$STAGE/bin/tmux" >/dev/null 2>&1 || die "could not ad-hoc sign bin/tmux"
  chmod 0755 "$STAGE/bin/tmux"

  cp "$WORK/tmux-$TMUX_VERSION/COPYING" "$STAGE/licenses/tmux-COPYING"
  cp "$WORK/libevent-$LIBEVENT_VERSION/LICENSE" "$STAGE/licenses/libevent-LICENSE"
  cp "$WORK/ncurses-$NCURSES_VERSION/COPYING" "$STAGE/licenses/ncurses-COPYING"
  [ "$OS" != Darwin ] || cp "$WORK/utf8proc-$UTF8PROC_VERSION/LICENSE.md" "$STAGE/licenses/utf8proc-LICENSE.md"
  {
    printf 'tmux %s (sha256 %s)\n' "$TMUX_VERSION" "$TMUX_SHA256"
    printf 'libevent %s (sha256 %s)\n' "$LIBEVENT_VERSION" "$LIBEVENT_SHA256"
    printf 'ncurses %s (sha256 %s)\n' "$NCURSES_VERSION" "$NCURSES_SHA256"
    [ "$OS" != Darwin ] || printf 'utf8proc %s (sha256 %s)\n' "$UTF8PROC_VERSION" "$UTF8PROC_SHA256"
    printf 'built for %s\n' "$KEY"
    if [ "$OS" = Linux ] && command -v objdump >/dev/null 2>&1; then
      printf 'needs glibc >= %s\n' "$(objdump -T "$STAGE/bin/tmux" | grep -o 'GLIBC_[0-9.]*' | sed 's/GLIBC_//' | sort -t. -k1,1n -k2,2n | tail -n 1)"
    fi
  } >"$STAGE/VERSION"

  # Linked against nothing but the C library (and on macOS the system frameworks libSystem pulls in).
  if [ "$OS" = Linux ] && command -v ldd >/dev/null 2>&1; then
    if grep -q . <<<"$(ldd "$STAGE/bin/tmux" | grep -Ev 'linux-vdso|ld-linux|libc\.so|libm\.so|libresolv\.so|libutil\.so|statically')"; then
      ldd "$STAGE/bin/tmux" >&2
      die "bin/tmux links a library other than the C library"
    fi
  fi
  if [ "$OS" = Darwin ] && command -v otool >/dev/null 2>&1; then
    if grep -q . <<<"$(otool -L "$STAGE/bin/tmux" | tail -n +2 | grep -v '/usr/lib/libSystem\|/usr/lib/libresolv')"; then
      otool -L "$STAGE/bin/tmux" >&2
      die "bin/tmux links a library other than libSystem"
    fi
  fi
  rm -rf "$BUILT.tmp"
  mv "$STAGE" "$BUILT.tmp"
  mv "$BUILT.tmp" "$BUILT"
fi

# Runs here, and says the pinned version.
v=$("$BUILT/bin/tmux" -V 2>&1) || die "the built tmux does not run: $v"
[ "$v" = "tmux $TMUX_VERSION" ] || die "the built tmux says '$v', expected 'tmux $TMUX_VERSION'"
rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
cp -R "$BUILT" "$DEST"
note "Bundled $v in $DEST ($(grep -E '^(built for|needs glibc)' "$DEST/VERSION" | tr '\n' ' '))"
