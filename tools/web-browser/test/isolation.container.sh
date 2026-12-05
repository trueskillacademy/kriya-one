#!/usr/bin/env bash
# SEC1 part 3 in a real agent container (test/isolation.container.mjs says what it checks): a throwaway container of
# the 0.4.11 image (the upgrade starts from it), this checkout mounted read-only at /src, removed afterwards.
# Usage: tools/web-browser/test/isolation.container.sh [image]   (default ghcr.io/trueskillacademy/kriya-one:0.4.11-<arch>)
# On a 0.4.12 image (the release gate) step A runs 0.4.11's tool from OLD_IMAGE and step B checks the image's own lines.
set -euo pipefail
here="$(cd "$(dirname "$0")/../../.." && pwd)"
arch=$(uname -m); case "$arch" in aarch64|arm64) arch=arm64;; *) arch=amd64;; esac
img="${1:-ghcr.io/trueskillacademy/kriya-one:0.4.11-$arch}"
name="wb-isolation-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
# An image with 0.4.12 built in (anything but 0.4.11): step A needs 0.4.11's own tool, copied out of the 0.4.11 image.
old=(); iso=()
case "$img" in
  *:0.4.11*) ;;
  *) oldimg="${OLD_IMAGE:-ghcr.io/trueskillacademy/kriya-one:0.4.11-$arch}"
     tmp=$(mktemp -d); trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
     cid=$(docker create "$oldimg"); docker cp "$cid:/opt/upa/tools/web-browser" "$tmp/web-browser"; docker rm "$cid" >/dev/null
     chmod -R a+rX "$tmp"
     old=(-v "$tmp:/old:ro"); iso=(-e ISO_IMAGE=new) ;;
esac
docker run -d --name "$name" --memory 4g --entrypoint sleep -v "$here:/src:ro" "${old[@]}" "$img" infinity >/dev/null
docker exec -u root "${iso[@]}" "$name" node /src/tools/web-browser/test/isolation.container.mjs
