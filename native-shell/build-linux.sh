#!/bin/bash
# Builds the shell on Linux, for the kind of computer this is (x64 or arm64), in a throwaway Docker container with
# Ubuntu 22.04, so that it starts there and on anything newer. Nothing is installed on this computer. See BUILD.md.
#   native-shell/build-linux.sh        result: native-shell/out/, with the size and SHA-256 for server/osshellparts.ts
#   native-shell/build-linux.sh --try  the same, then tried inside the container, without a screen (after npm ci)
#   CPUS=4 native-shell/build-linux.sh how many cores it may use (default: half of them)
set -euo pipefail
cd "$(dirname "$0")"
RUST_VERSION="$(sed -n 's/^channel = "\(.*\)"$/\1/p' rust-toolchain.toml)"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) arch=x64; machine='x86-64'; loader=ld-linux-x86-64.so.2 ;;
  Linux-aarch64) arch=arm64; machine='ARM aarch64'; loader=ld-linux-aarch64.so.1 ;;
  *) echo "This runs on Linux, x64 or arm64."; exit 1 ;;
esac
f="kriya-app-shell-linux-$arch"

if [ "${1:-}" != --inside ]; then
  command -v docker >/dev/null || { echo "Docker is missing."; exit 1; }
  half=$(( ($(nproc) + 1) / 2 ))
  cpus="${CPUS:-$half}"
  image=kriya-app-shell-build
  docker build -q --build-arg RUST_VERSION="$RUST_VERSION" --target build -t "$image" - < linux.Dockerfile >/dev/null
  mkdir -p out gen target/linux # gen/: Tauri writes its schemas there
  # The sources can't be changed by the build, and it runs as the person, not as root.
  box=(docker run --rm --cpus "$cpus" --user "$(id -u):$(id -g)" -e HOME=/tmp -e CARGO_BUILD_JOBS="$cpus" -v "$PWD:/shell:ro" -v "$PWD/out:/shell/out" -v "$PWD/gen:/shell/gen" -v "$PWD/target/linux:/shell/target" -w /shell)
  "${box[@]}" -e CARGO_HOME=/shell/target/cargo "$image" bash build-linux.sh --inside
  if [ "${1:-}" = --try ]; then
    docker build -q --build-arg RUST_VERSION="$RUST_VERSION" --target try -t "$image-try" - < linux.Dockerfile >/dev/null
    node="$(readlink -f "$(command -v node)")"
    docker run --rm --init --cpus "$cpus" --user "$(id -u):$(id -g)" --network none -e HOME=/tmp -v /etc/passwd:/etc/passwd:ro -v "$PWD/..:/repo:ro" -v "$node:/usr/local/bin/node:ro" -v "$PWD/out:/out" -w /repo "$image-try" \
      sh -c "node native-shell/try/linux.mjs /out/$f /out && node native-shell/try/more.mjs /out/$f && KRIYA_SHELL_DIST=/out APP_SHOTS=/out node --test test/osnewapp-linux.test.ts"
  fi
  exit 0
fi

# ---- inside the container
# The file is public: no folder of the computer it was built on may stand in it.
sep=$'\x1f'
export CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=/opt/rustup=/rust${sep}--remap-path-prefix=/shell/target/cargo=/cargo"
# Side by side, within the cores the container has: two folders, no waiting for each other.
cargo test --locked &
tests=$!
cargo build --release --locked || { wait "$tests" || true; exit 1; }
wait "$tests"
cp target/release/kriya-app-shell "out/$f"
[[ "$(file -b "out/$f")" == *"$machine"* ]] || { echo "$f is for another kind of computer"; exit 1; }
if grep -qaE '/home/|/shell/target/cargo' "out/$f"; then echo "$f names a folder of the computer it was built on"; exit 1; fi
# Ubuntu 22.04 has glibc 2.35.
newest="$(objdump -T "out/$f" | grep -oE 'GLIBC_[0-9.]+' | sort -Vu | tail -n 1)"
[ "$(printf '%s\n' GLIBC_2.35 "$newest" | sort -V | tail -n 1)" = GLIBC_2.35 ] || { echo "$f needs $newest: too new for Ubuntu 22.04"; exit 1; }
# Only what comes with GTK 3, WebKitGTK 4.1 and ALSA (server/osshelllinux.ts says so when they are missing).
known="^($loader|lib(c|m|gcc_s|dl|pthread|rt|asound|gtk-3|gdk-3|gdk_pixbuf-2.0|cairo|cairo-gobject|pango-1.0|pangocairo-1.0|harfbuzz|atk-1.0|glib-2.0|gobject-2.0|gio-2.0|soup-3.0|webkit2gtk-4.1|javascriptcoregtk-4.1|X11|dbus-1)\.so\.[0-9]+)$"
needs="$(objdump -p "out/$f" | awk '$1 == "NEEDED" { print $2 }')"
if grep -vE "$known" <<<"$needs"; then echo "$f needs a library Kriya does not look for"; exit 1; fi
echo "needs: $(tr '\n' ' ' <<<"$needs")($newest)"
echo "'linux-$arch': { file: '$f', size: $(stat -c %s "out/$f"), sha256: '$(sha256sum "out/$f" | cut -d' ' -f1)' },"
