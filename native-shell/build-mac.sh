#!/bin/bash
# Builds the shell on a Mac, for both kinds of Mac. NOT RUN YET: written on Linux, see BUILD.md.
#   native-shell/build-mac.sh       result: native-shell/out/, with the size and SHA-256 for server/osshellparts.ts
set -euo pipefail
cd "$(dirname "$0")"
[ "$(uname -s)" = Darwin ] || { echo "This runs on a Mac only."; exit 1; }
command -v cargo >/dev/null || { echo "Rust is missing: https://rustup.rs"; exit 1; }
xcode-select -p >/dev/null 2>&1 || { echo "Apple's Command Line Tools are missing: xcode-select --install"; exit 1; }
export MACOSX_DEPLOYMENT_TARGET=11.0
mkdir -p out
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cargo test --locked
for pair in aarch64-apple-darwin:arm64 x86_64-apple-darwin:x64; do
  cargo build --release --locked --target "${pair%%:*}"
  f="out/kriya-app-shell-darwin-${pair##*:}"
  cp "${CARGO_TARGET_DIR:-target}/${pair%%:*}/release/kriya-app-shell" "$f"
  # A signature without an account, so that a Mac with Apple's own chip starts it at all. Kriya signs again after packing.
  codesign --force --sign - --timestamp=none "$f"
  echo "'darwin-${pair##*:}': { file: '$(basename "$f")', size: $(stat -f %z "$f"), sha256: '$(shasum -a 256 "$f" | cut -d' ' -f1)' },"
done
