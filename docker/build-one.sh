#!/bin/bash
# Build Kriya One for this machine's architecture: the base image of this checkout (docker/agent.Dockerfile,
# kriya-agent:one-base), then the Kriya One layer on it (kriya-one:local and kriya-one:<sha>).
#   docker/build-one.sh                 KRIYA_ONE_IMAGE=name:tag (and KRIYA_ONE_BASE=name:tag) to name them otherwise
# Another architecture: docker buildx build --platform linux/amd64 … for both Dockerfiles (QEMU is slow).
set -euo pipefail
cd "$(dirname "$0")/.."
sha=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
[ -z "$(git status --porcelain 2>/dev/null)" ] || sha="$sha-dirty"
version=$(node -p 'require("./package.json").version')
base="${KRIYA_ONE_BASE:-kriya-agent:one-base}"
image="${KRIYA_ONE_IMAGE:-kriya-one:local}"
# WITH_CLAUDE_CODE=0: Claude Code (proprietary) is not in Kriya One's image; it installs on first use.
docker build -f docker/agent.Dockerfile -t "$base" --build-arg WITH_CLAUDE_CODE=0 \
  --build-arg UPA_VERSION="$version+$sha" --build-arg KRIYA_VERSION="$version" --build-arg KRIYA_REVISION="$sha" .
# KRIYA_HOST_TARGETS="linux/amd64 linux/arm64": fewer kriya-host builds in the image (default: every OS and arch).
targets=()
[ -z "${KRIYA_HOST_TARGETS:-}" ] || targets=(--build-arg "KRIYA_HOST_TARGETS=$KRIYA_HOST_TARGETS")
docker build -f docker/one.Dockerfile -t "$image" -t "${image%%:*}:$sha" \
  --build-arg BASE="$base" --build-arg KRIYA_VERSION="$version" --build-arg KRIYA_REVISION="$sha" \
  --build-arg KRIYA_HOST_VERSION="$version+$sha" "${targets[@]}" .
docker image inspect "$image" --format "$image: {{.Size}} bytes ({{.Architecture}})"
