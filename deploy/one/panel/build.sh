#!/bin/sh
# Build kriya-one-panel (the "Kriya One Server" control app) for linux, darwin, windows × amd64, arm64 into $1
# (default dist/panel/): kriya-one-panel-<os>-<arch>[.exe] and their SHA256SUMS. Static (CGO off), Go's standard library
# only; on Windows a GUI program (no console window when its shortcut opens it). A local Go, else the golang image through Docker. KRIYA_PANEL_TARGETS="linux/arm64" builds fewer.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/../../../dist/panel}
mkdir -p "$out"
out=$(cd "$out" && pwd)
targets=${KRIYA_PANEL_TARGETS:-"linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"}
version=${KRIYA_PANEL_VERSION:-$(cat "$here/../../../VERSION" 2>/dev/null || echo dev)}
# shellcheck disable=SC2016 # the build script's own $t, $os, $arch expand where it runs (here or in the Go image)
script='set -e; for t in '"$targets"'; do os=${t%/*}; arch=${t#*/}; ext=; gui=; [ "$os" = windows ] && ext=.exe && gui=" -H windowsgui";
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w$gui -X main.version='"$version"'" -o /out/kriya-one-panel-$os-$arch$ext . ; echo "built kriya-one-panel-$os-$arch$ext"; done'
if command -v go >/dev/null 2>&1; then
  cd "$here" && sh -c "$(echo "$script" | sed "s#/out/#$out/#g")"
else
  docker run --rm -v "$here":/src:ro -v "$out":/out -w /src -e GOCACHE=/tmp/gocache -e GOFLAGS=-buildvcs=false -u "$(id -u):$(id -g)" golang:1.24 sh -c "$script"
fi
(cd "$out" && sha256sum kriya-one-panel-* 2>/dev/null >SHA256SUMS || shasum -a 256 kriya-one-panel-* >SHA256SUMS)
echo "kriya-one-panel $version: $out"
