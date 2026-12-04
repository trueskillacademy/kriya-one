#!/bin/bash
# build-amd64.sh <sha8> <version> [tag-suffix]: the Kriya One linux/amd64 image, built ON an x86-64 machine (the "amd64
# builder") with a PERSISTENT BuildKit cache. remote-build.sh sends it there with the source; it can also run by hand.
# Input: a source tarball (git archive of a clean commit) on stdin or at $SRC_TGZ. Work folder: $KRIYA_BUILD_ROOT
# (default ~/kriya-build).
# - WITH_CLAUDE_CODE=0: Claude Code is proprietary and installs on first use; it is never built into a release image.
# - The builder is a dedicated docker-container buildx builder, "kriya-amd64": its BuildKit state (the cache) is its own
#   docker volume, so it survives rebuilds and reboots and never mixes with, or prunes, the machine's default builder
#   cache. GC keeps up to 40 GB (maxUsedSpace = "40GB": BuildKit 0.35 reads a bare number as bytes).
# - Both stages (agent.Dockerfile, then one.Dockerfile on it) are one `buildx bake`: one.Dockerfile's
#   FROM kriya-agent:one-base comes from the agent target (a named context), so no intermediate image is needed.
# - The result is a docker-archive tar at <root>/out/kriya-one-<version>-<sha8>-amd64.tar (nothing is loaded into
#   the builder's docker, nothing is pushed: no registry login is used or needed).
set -euo pipefail
sha=${1:?sha8}; version=${2:?version}; suffix=${3:-}
B=${KRIYA_AMD64_BUILDER:-kriya-amd64}  # the buildx builder (an existing warm one: KRIYA_AMD64_BUILDER=its name)
root=${KRIYA_BUILD_ROOT:-$HOME/kriya-build}
src=$root/src-$sha$suffix
out=$root/out
mkdir -p "$root" "$out"
if [ -n "${SRC_TGZ:-}" ]; then tgz=$SRC_TGZ; else tgz=-; fi
if [ ! -d "$src" ] || [ "${KEEP_SRC:-0}" != 1 ]; then
  rm -rf "$src"; mkdir -p "$src"
  tar -xzf "$tgz" -C "$src"
fi
cd "$src"
[ "$(tr -d '[:space:]' < VERSION)" = "$version" ] || { echo "VERSION in the tree is not $version" >&2; exit 1; }

cat > "$root/buildkitd.toml" <<'EOF'
[worker.oci]
  gc = true
  maxUsedSpace = "40GB"
EOF
# A builder made with another config (it is read when the builder is created): make it again.
if docker buildx inspect "$B" >/dev/null 2>&1 && ! docker exec "buildx_buildkit_${B}0" cat /etc/buildkit/buildkitd.toml 2>/dev/null | grep -q 'maxUsedSpace = "40GB"'; then
  docker buildx rm "$B"
fi
if ! docker buildx inspect "$B" >/dev/null 2>&1; then
  docker buildx create --name "$B" --driver docker-container --buildkitd-config "$root/buildkitd.toml" --platform linux/amd64
fi
docker buildx inspect --bootstrap "$B" >/dev/null

cc=$(sed -n "s/^export const CLAUDE_CODE_VERSION = '\([0-9.]*\)';$/\1/p" server/claudecode.ts)
name=${IMAGE:-kriya-one}:$version-$sha-amd64$suffix
tar=$out/kriya-one-$version-$sha-amd64$suffix.tar
# The per-release labels remote-build.sh sends (KRIYA_LABELS_B64: KEY=VALUE lines, base64) as an HCL map: backslashes
# and quotes escaped, ${ and %{ doubled so HCL takes them literally. None sent: the Dockerfile's labels only.
labels_hcl=""
while IFS= read -r l; do
  [ -n "$l" ] || continue
  k=${l%%=*}; v=${l#*=}
  v=${v//\\/\\\\}; v=${v//\"/\\\"}; v=${v//\$\{/\$\$\{}; v=${v//%\{/%%\{}
  labels_hcl="$labels_hcl \"$k\" = \"$v\","
done < <(printf '%s' "${KRIYA_LABELS_B64:-}" | base64 -d 2>/dev/null)
cat > "$root/bake-$sha$suffix.hcl" <<EOF
target "agent" {
  context    = "."
  dockerfile = "docker/agent.Dockerfile"
  platforms  = ["linux/amd64"]
  args = { WITH_CLAUDE_CODE = "0", UPA_VERSION = "$version+$sha", KRIYA_VERSION = "$version", KRIYA_REVISION = "$sha", CLAUDE_CODE_VERSION = "$cc" }
}
target "one" {
  context    = "."
  dockerfile = "docker/one.Dockerfile"
  platforms  = ["linux/amd64"]
  contexts   = { "kriya-agent:one-base" = "target:agent" }
  args = { BASE = "kriya-agent:one-base", KRIYA_VERSION = "$version", KRIYA_REVISION = "$sha", KRIYA_HOST_VERSION = "$version+$sha" }
  labels = {${labels_hcl%,} }
  output = ["type=docker,name=$name,dest=$tar"]
}
EOF
t0=$(date +%s)
fresh=(); [ "${FRESH:-0}" != 1 ] || fresh=(--pull --no-cache)  # a release: Ubuntu's current updates, not the cache's
docker buildx bake "${fresh[@]}" --allow=fs.write="$out" --builder "$B" --progress=plain -f "$root/bake-$sha$suffix.hcl" one  # newer buildx asks for the entitlement
t1=$(date +%s)
sha256sum "$tar" > "$tar.sha256"
echo "DESK-BUILD-DONE name=$name tar=$tar bytes=$(stat -c %s "$tar") build_seconds=$((t1 - t0))"
docker buildx du --builder "$B" 2>/dev/null | tail -1
