#!/bin/sh
# image-sources.sh IMAGE OUTDIR [--fetch]: what a published Kriya One image's (L)GPL obligations need, from the image.
#
# The image is an aggregate (THIRD_PARTY_LICENSES.md, "Container image"): Kriya One's Apache-2.0 code runs next to
# Ubuntu 24.04 packages, many under the GPL or LGPL (bash, coreutils, git, gcc, iptables, ffmpeg built with
# --enable-gpl, libmp3lame, …). Kriya One only runs them as separate programs; nothing of ours links to them. Whoever
# publishes an image offers the Corresponding Source of those packages (NOTICE, "Source code for the container image").
# This script makes that source set:
#   OUTDIR/packages.tsv     every Debian package in the image: package, version, source package, source version
#   OUTDIR/copyleft.tsv     the ones whose copyright file names the GPL, LGPL, AGPL or MPL
#   OUTDIR/copyright.tar.gz every /usr/share/doc/*/copyright in the image (they are also inside the image)
#   OUTDIR/src/             with --fetch: the exact Ubuntu source packages of copyleft.tsv (apt-get source in a
#                           ubuntu:24.04 container with deb-src on; a version no longer in the archive is listed
#                           in OUTDIR/src/MISSING.txt: fetch it from snapshot.ubuntu.com, or rebuild the image first)
# Publish OUTDIR/src (and packages.tsv) next to the release, e.g. as a GitHub release asset "kriya-one-VERSION-sources",
# and keep it for three years after the image's last download (GPL-2.0 §3(b)).
# Also from upstream, by version (docs/RELEASING.md): Node.js (official image), Chromium (Playwright's build), uv.
set -eu
IMAGE=${1:?usage: image-sources.sh IMAGE OUTDIR [--fetch]}
OUT=${2:?usage: image-sources.sh IMAGE OUTDIR [--fetch]}
FETCH=${3:-}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)

docker run --rm --entrypoint sh "$IMAGE" -c '
  dpkg-query -W -f "\${Package}\t\${Version}\t\${source:Package}\t\${source:Version}\n" | sort' >"$OUT/packages.tsv"

docker run --rm --entrypoint sh "$IMAGE" -c '
  for f in /usr/share/doc/*/copyright; do
    p=${f#/usr/share/doc/}; p=${p%/copyright}
    l=$(grep -oE "(GNU )?(Lesser|Library|Affero)? ?General Public License|LGPL[-0-9.+]*|AGPL[-0-9.+]*|GPL[-0-9.+]*|\\bMPL-[0-9.]+|Mozilla Public License" "$f" | sort -u | tr "\n" ";" | sed "s/;$//")
    [ -n "$l" ] && printf "%s\t%s\n" "$p" "$l"
  done' | sort >"$OUT/copyleft-by-doc.tsv"

# doc folder name → its binary package (the folder is the package name; a few are a library's versioned name too).
awk -F'\t' 'NR==FNR { lic[$1]=$2; next } ($1 in lic) || (sub(/:.*/, "", $1) && ($1 in lic)) { print $1"\t"$2"\t"$3"\t"$4"\t"lic[$1] }' \
  "$OUT/copyleft-by-doc.tsv" "$OUT/packages.tsv" | sort -u >"$OUT/copyleft.tsv"
rm -f "$OUT/copyleft-by-doc.tsv"

docker run --rm --entrypoint sh "$IMAGE" -c 'cd / && tar -czf - usr/share/doc/*/copyright 2>/dev/null' >"$OUT/copyright.tar.gz"
docker image inspect "$IMAGE" --format '{{.Id}} {{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}' >"$OUT/IMAGE.txt"
echo "image-sources: $(wc -l <"$OUT/packages.tsv") packages, $(wc -l <"$OUT/copyleft.tsv") copyleft, $(cut -f3,4 "$OUT/copyleft.tsv" | sort -u | wc -l) source packages → $OUT"

[ "$FETCH" = --fetch ] || exit 0
mkdir -p "$OUT/src"
# IMAGE_SOURCES_ONLY="ffmpeg lame": only these source packages (a quick check of the fetch).
cut -f3,4 "$OUT/copyleft.tsv" | sort -u | awk -F'\t' -v only="${IMAGE_SOURCES_ONLY:-}" 'only == "" || index(" " only " ", " " $1 " ")' >"$OUT/src/SOURCES.tsv"
docker run --rm -v "$OUT/src:/src" -w /src -e HOME=/tmp ubuntu:24.04 sh -c '
  set -e
  sed -i "s/^Types: deb$/Types: deb deb-src/" /etc/apt/sources.list.d/ubuntu.sources
  apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends dpkg-dev ca-certificates >/dev/null
  : >MISSING.txt
  while IFS="	" read -r p v; do
    [ -n "$p" ] || continue
    apt-get source -qq --download-only "$p=$v" >/dev/null 2>&1 && continue
    echo "$p $v" >>MISSING.txt
  done <SOURCES.tsv
  chown -R '"$(id -u):$(id -g)"' /src'
echo "image-sources: fetched $(find "$OUT/src" -maxdepth 1 -name '*.dsc' | wc -l) source packages; missing: $(wc -l <"$OUT/src/MISSING.txt") (see MISSING.txt)"
