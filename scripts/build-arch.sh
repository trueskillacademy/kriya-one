#!/bin/bash
# build-arch.sh [ARCH] [SRC]: the Kriya One release image for linux/ARCH (default: this machine's), from a CLEAN tree
# (default: this checkout; a release builds from a fresh `git worktree add --detach` of the tag, so nothing untracked,
# such as .ci-local/ or dist/, can reach the build context). The base (docker/agent.Dockerfile, WITH_CLAUDE_CODE=0:
# no Claude Code) and the Kriya One layer (docker/one.Dockerfile), with the default docker driver into the local store.
#   IMAGE=kriya-one (default) → IMAGE:VERSION-ARCH and IMAGE:SHA-ARCH; the base is IMAGE-base:rel-ARCH. Nothing is pushed.
#   FRESH=1: the base without the build cache and with a fresh ubuntu:24.04 (--pull --no-cache), so it has Ubuntu's
#   current updates: use it for a release (a cached base keeps the packages of whenever it was first built).
set -euo pipefail
arch=${1:-$(case "$(uname -m)" in aarch64|arm64) echo arm64 ;; *) echo amd64 ;; esac)}
cd "${2:-$(dirname "$0")/..}"
image=${IMAGE:-kriya-one}
sha=$(git rev-parse --short HEAD)
if [ -n "$(git status --porcelain)" ]; then
  [ "${ALLOW_DIRTY:-0}" = 1 ] || { echo "build-arch: uncommitted changes in $(pwd) (commit them, build from a clean worktree, or ALLOW_DIRTY=1)" >&2; exit 1; }
  sha="$sha-dirty"
fi
[ ! -d .ci-local ] || grep -qx '.ci-local' .dockerignore || { echo "build-arch: .ci-local/ is here and not in .dockerignore" >&2; exit 1; }
version=$(node -p 'require("./package.json").version')
fresh=(); [ "${FRESH:-0}" != 1 ] || fresh=(--pull --no-cache)
cc=$(sed -n "s/^export const CLAUDE_CODE_VERSION = '\([0-9.]*\)';$/\1/p" server/claudecode.ts)
docker build "${fresh[@]}" --platform "linux/$arch" -f docker/agent.Dockerfile -t "$image-base:rel-$arch" --build-arg WITH_CLAUDE_CODE=0 \
  --build-arg UPA_VERSION="$version+$sha" --build-arg KRIYA_VERSION="$version" --build-arg KRIYA_REVISION="$sha" --build-arg CLAUDE_CODE_VERSION="$cc" .
# The per-release labels (docs/WHATS-NEW.md): the short description, the website, and the release notes link that
# Settings → System shows when an update is available (scripts/release-notes.mjs --labels).
labels=(); while IFS= read -r l; do labels+=(--label "$l"); done < <(node scripts/release-notes.mjs --labels "$version")
docker build --platform "linux/$arch" -f docker/one.Dockerfile -t "$image:$version-$arch" -t "$image:$sha-$arch" "${labels[@]}" \
  --build-arg BASE="$image-base:rel-$arch" --build-arg KRIYA_VERSION="$version" --build-arg KRIYA_REVISION="$sha" \
  --build-arg KRIYA_HOST_VERSION="$version+$sha" .
docker image inspect "$image:$version-$arch" --format "$image:$version-$arch {{.Architecture}} {{.Size}} rev={{index .Config.Labels \"org.opencontainers.image.revision\"}}"
