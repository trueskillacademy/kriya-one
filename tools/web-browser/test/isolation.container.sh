#!/usr/bin/env bash
# SEC1 part 3 in a real agent container (test/isolation.container.mjs says what it checks): a throwaway container of
# the 0.4.11 image (the upgrade starts from it), this checkout mounted read-only at /src, removed afterwards.
# Usage: tools/web-browser/test/isolation.container.sh [image]   (default ghcr.io/trueskillacademy/kriya-one:0.4.11-<arch>)
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
arch=$(uname -m); case "$arch" in aarch64|arm64) arch=arm64;; *) arch=amd64;; esac
img="${1:-ghcr.io/trueskillacademy/kriya-one:0.4.11-$arch}"
name="wb-isolation-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$name" --memory 4g --entrypoint sleep -v "$here:/src:ro" "$img" infinity >/dev/null
docker exec -u root "$name" node /src/tools/web-browser/test/isolation.container.mjs
