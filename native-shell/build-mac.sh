#!/bin/bash
# Builds the shell on a Mac, for both kinds of Mac, and looks at the result without starting it. See BUILD.md.
#   native-shell/build-mac.sh       result: native-shell/out/, with the size and SHA-256 for server/osshellparts.ts
set -euo pipefail
cd "$(dirname "$0")"
[ "$(uname -s)" = Darwin ] || { echo "This runs on a Mac only."; exit 1; }
command -v cargo >/dev/null || { echo "Rust is missing: https://rustup.rs"; exit 1; }
xcode-select -p >/dev/null 2>&1 || { echo "Apple's Command Line Tools are missing: xcode-select --install"; exit 1; }
export MACOSX_DEPLOYMENT_TARGET=11.0
mkdir -p out
# The file is public: no folder and no user name of the Mac it was built on may stand in it.
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
sep=$'\x1f'
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$HOME=/home${sep}--remap-path-prefix=$PWD=/shell${sep}--remap-path-prefix=$cargo_home=/cargo"
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cargo test --locked
for pair in aarch64-apple-darwin:arm64 x86_64-apple-darwin:x64; do
  cargo build --release --locked --target "${pair%%:*}"
  f="out/kriya-app-shell-darwin-${pair##*:}"
  cp "${CARGO_TARGET_DIR:-target}/${pair%%:*}/release/kriya-app-shell" "$f"
  # A signature without an account, so that a Mac with Apple's own chip starts it at all. Kriya signs again after packing.
  codesign --force --sign - --timestamp=none --identifier one.kriya.app.shell "$f"
  codesign --verify --strict "$f"
  for p in "$HOME" "$PWD" "$cargo_home" /Users/; do
    if grep -qaF -- "$p" "$f"; then echo "$f names a folder of this Mac: $p"; exit 1; fi
  done
  [ "$(lipo -archs "$f")" = "$([ "${pair##*:}" = x64 ] && echo x86_64 || echo arm64)" ] || { echo "$f is for another kind of Mac"; exit 1; }
  grep -qE '^ +(minos|version) 11\.0$' <<<"$(otool -l "$f")" || { echo "$f does not say macOS 11.0"; exit 1; }
  # Core Audio's taps came with macOS 14.2: linked strictly, the program would not start on an older Mac.
  if dyld_info -imports "$f" | grep ProcessTap | grep -v weak-import; then echo "$f would not start on an older Mac"; exit 1; fi
  if otool -L "$f" | tail -n +2 | grep -vE '^[[:space:]]+(/System/Library/|/usr/lib/)'; then echo "$f needs a library that is not part of macOS"; exit 1; fi
  echo "'darwin-${pair##*:}': { file: '$(basename "$f")', size: $(stat -f %z "$f"), sha256: '$(shasum -a 256 "$f" | cut -d' ' -f1)' },"
done
