#!/usr/bin/env bash
# SBOMs (software bills of materials) for a Kriya One release, in CycloneDX 1.6 JSON and SPDX 2.3 JSON, made with syft
# (https://github.com/anchore/syft, Apache-2.0). Optional: npm run release -- --sbom calls it to add them to the GitHub
# Release's assets (dist/release/, listed in SHA256SUMS); docs/SECURITY-SUPPLY-CHAIN.md has the rest.
#   scripts/sbom.sh [--out DIR] [--version V] [--image REF]... [--no-source]
#     --out DIR      where the files go (default dist/sbom)
#     --version V    the version in the file names (default: VERSION)
#     --image REF    an image to describe, as syft takes it: docker:ghcr.io/…/kriya-one:0.4.10-arm64 (the local Docker
#                    daemon), docker-archive:/path/image.tar (docker save), registry:ghcr.io/… (pulls, no daemon).
#                    Repeat for each arch. The file name gets the image's arch (from its config), e.g.
#                    kriya-one-0.4.10-image-arm64.cdx.json.
#     --no-source    skip the source SBOM (the repository's dependencies: package-lock.json, every package.json, the Go
#                    modules of host/ and deploy/one/panel/)
# Writes <out>/kriya-one-<V>-{source,image-<arch>}.{cdx,spdx}.json and <out>/SBOM-SHA256SUMS. Needs syft on PATH (or
# SYFT=/path/to/syft); prints its version into each file's tool list. Changes nothing outside <out>.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$REPO/dist/sbom"
VERSION="$(tr -d '[:space:]' < "$REPO/VERSION")"
IMAGES=()
SOURCE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --out) OUT="$2"; shift 2 ;;
    --version) VERSION="$2"; shift 2 ;;
    --image) IMAGES+=("$2"); shift 2 ;;
    --no-source) SOURCE=0; shift ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "sbom: unknown argument $1 (--help)" >&2; exit 2 ;;
  esac
done
SYFT="${SYFT:-syft}"
command -v "$SYFT" >/dev/null || { echo "sbom: syft not found (install: https://github.com/anchore/syft/releases, or SYFT=/path)" >&2; exit 1; }
[ "$SOURCE" = 1 ] || [ ${#IMAGES[@]} -gt 0 ] || { echo "sbom: nothing to do (--no-source and no --image)" >&2; exit 2; }
mkdir -p "$OUT"
export SYFT_CHECK_FOR_APP_UPDATE=false
echo "sbom: $("$SYFT" version 2>/dev/null | awk '/^Version:/{print "syft " $2}')"

made=()
if [ "$SOURCE" = 1 ]; then
  # The lockfile and manifests, not node_modules (the lockfile is the record) nor build output; git-ignored and
  # generated trees are left out the same way.
  base="kriya-one-$VERSION-source"
  "$SYFT" scan "dir:$REPO" -q --source-name kriya-one --source-version "$VERSION" \
    --exclude './.git' --exclude './**/node_modules' --exclude './dist' --exclude './host-dist' --exclude './test' \
    --exclude './coverage' \
    -o "cyclonedx-json@1.6=$OUT/$base.cdx.json" -o "spdx-json@2.3=$OUT/$base.spdx.json"
  made+=("$base.cdx.json" "$base.spdx.json")
fi
for ref in "${IMAGES[@]+"${IMAGES[@]}"}"; do
  tmp="$(mktemp -d)"
  "$SYFT" scan "$ref" -q --source-name kriya-one --source-version "$VERSION" \
    -o "cyclonedx-json@1.6=$tmp/i.cdx.json" -o "spdx-json@2.3=$tmp/i.spdx.json" -o "syft-json=$tmp/i.syft.json"
  arch="$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(j.source?.metadata?.architecture||"unknown")' "$tmp/i.syft.json")"
  base="kriya-one-$VERSION-image-$arch"
  mv "$tmp/i.cdx.json" "$OUT/$base.cdx.json"; mv "$tmp/i.spdx.json" "$OUT/$base.spdx.json"; rm -rf "$tmp"
  made+=("$base.cdx.json" "$base.spdx.json")
done
# SBOM-SHA256SUMS: this run's files, plus the lines of earlier runs into the same folder for other files (one run per
# arch, then the source, end up in one list).
(
  cd "$OUT"
  keep="$( [ -f SBOM-SHA256SUMS ] && awk -v made="$(printf '%s ' "${made[@]}")" 'BEGIN{n=split(made,m," "); for(i=1;i<=n;i++) skip[m[i]]=1} !($2 in skip)' SBOM-SHA256SUMS || true)"
  { [ -n "$keep" ] && printf '%s\n' "$keep"; sha256sum "${made[@]}"; } | sort -k2 > SBOM-SHA256SUMS.new
  mv SBOM-SHA256SUMS.new SBOM-SHA256SUMS
)
for f in "${made[@]}"; do
  # Packages (components with a purl); CycloneDX from syft also lists the image's files as components.
  n="$(node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).components||[];console.log(c.filter((x)=>x.purl).length+" packages, "+c.length+" components")' "$OUT/$f" 2>/dev/null || true)"
  case "$f" in *.cdx.json) echo "sbom: $OUT/$f ($n)" ;; *) echo "sbom: $OUT/$f" ;; esac
done
