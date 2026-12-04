#!/bin/sh
# Build the kriya-host binaries Kriya One serves at /host/bin/ (host-dist/, or $1):
# linux, darwin, windows × amd64, arm64. Static (CGO off); one module (github.com/ebitengine/purego: macOS IOKit
# without cgo, clicker_darwin.go), fetched on the first build. Uses a local Go if there is one, else the
# golang image through Docker. KRIYA_HOST_TARGETS="linux/amd64 linux/arm64" builds fewer.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/../host-dist}
mkdir -p "$out"
out=$(cd "$out" && pwd)
targets=${KRIYA_HOST_TARGETS:-"linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"}
version=${KRIYA_HOST_VERSION:-$(git -C "$here" describe --always --dirty 2>/dev/null || echo dev)}
# shellcheck disable=SC2016 # the build script's own \$t, \$os, \$arch expand where it runs (here or in the Go image)
script='set -e; for t in '"$targets"'; do os=${t%/*}; arch=${t#*/}; ext=; [ "$os" = windows ] && ext=.exe;
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w -X main.version='"$version"'" -o /out/kriya-host-$os-$arch$ext . ; echo "built kriya-host-$os-$arch$ext"; done'
if command -v go >/dev/null 2>&1; then
  cd "$here" && sh -c "$(echo "$script" | sed "s#/out/#$out/#g")"
else
  docker run --rm -v "$here":/src:ro -v "$out":/out -w /src -e GOCACHE=/tmp/gocache -e GOMODCACHE=/tmp/gocache/mod -e GOFLAGS=-buildvcs=false -u "$(id -u):$(id -g)" golang:1.26-alpine sh -c "$script"
fi
