#!/bin/bash
# remote-build.sh <commit> [tag-suffix] [patch-file]: build Kriya One's linux/amd64 image on an x86-64 machine over ssh
# (build-amd64.sh there), bring the image back and `docker load` it here as ${IMAGE:-kriya-one}:<version>-<sha8>-amd64.
# Prints the wall time of each part. QEMU on an arm64 machine is far too slow for this (and Node segfaults under it).
#   KRIYA_AMD64_SSH="ssh -o BatchMode=yes builder" scripts/amd64-builder/remote-build.sh v0.4.8
# KRIYA_AMD64_SSH: the ssh command that reaches the builder (it needs Docker with buildx; no registry login).
# patch-file (optional): a patch applied to the tree before sending (a warm-rebuild test).
set -euo pipefail
commit=${1:?commit}; suffix=${2:-}; patch=${3:-}
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
read -r -a SSH <<<"${KRIYA_AMD64_SSH:?set KRIYA_AMD64_SSH to the ssh command of the amd64 builder}"
sha=$(git -C "$repo" rev-parse --short=8 "$commit")
version=$(git -C "$repo" show "$commit:VERSION" | tr -d '[:space:]')
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
T0=$(date +%s)
git -C "$repo" archive --format=tar "$commit" > "$tmp/src.tar"
if [ -n "$patch" ]; then mkdir "$tmp/t"; tar -xf "$tmp/src.tar" -C "$tmp/t"; (cd "$tmp/t" && patch -p1 < "$patch" >/dev/null); tar -C "$tmp/t" -cf "$tmp/src.tar" .; fi
gzip -1 "$tmp/src.tar"
"${SSH[@]}" 'mkdir -p ~/kriya-build && cat > ~/kriya-build/build-amd64.sh && chmod +x ~/kriya-build/build-amd64.sh' < "$here/build-amd64.sh"
"${SSH[@]}" "FRESH=${FRESH:-0} IMAGE=${IMAGE:-kriya-one} KRIYA_AMD64_BUILDER=${KRIYA_AMD64_BUILDER:-kriya-amd64} ~/kriya-build/build-amd64.sh $sha $version $suffix" < "$tmp/src.tar.gz"
T1=$(date +%s)
tar=kriya-build/out/kriya-one-$version-$sha-amd64$suffix.tar
"${SSH[@]}" "cat ~/$tar" | docker load
"${SSH[@]}" "cat ~/$tar.sha256" | sed 's#  .*/#  #'
T2=$(date +%s)
echo "WALL sync+build=$((T1 - T0))s transfer+load=$((T2 - T1))s total=$((T2 - T0))s image=${IMAGE:-kriya-one}:$version-$sha-amd64$suffix"
