#!/bin/sh
# Put Kriya Host's portal files (npm run stage:portal → dist/portal/) into the Kriya portal checkout, where its
# ./build.sh picks them up (release/kriya-host/ → .deploy/: /kriya-host.tgz, /kriya-clicker.tgz, /host/…, and the
# tarballs' lines added to /SHA256SUMS). release/ is never committed in the portal (its .gitignore). --commit makes a
# LOCAL commit of the portal files that serve Kriya Host (build.sh, firebase.json, README.md) when they have changes,
# and of nothing else: other work in progress there stays as it is. No push, no deploy. See docs/KRIYA-HOST-NPX.md.
#   scripts/portal-copy.sh [--commit] [--build] [PORTAL_DIR]
# Older Kriya Host versions: a Kriya One updates its machines to its OWN version from <portal>/host/<version>/ (KH1),
# so the portal keeps serving the last KRIYA_HOST_KEEP (default 3) host/<version>/ folders, the copied one included
# and always kept; the others are the newest already in the portal, each checked against its SHA256SUMS first.
# PORTAL_DIR: default $KRIYA_PORTAL_DIR, else ../kriya-portal next to this checkout. --build: run its ./build.sh after.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
src=$here/dist/portal
commit=0
build=0
portal=${KRIYA_PORTAL_DIR:-$here/../kriya-portal}
for a in "$@"; do
  case $a in
    --commit) commit=1 ;;
    --build) build=1 ;;
    -*) echo "portal-copy: unknown option $a" >&2; exit 2 ;;
    *) portal=$a ;;
  esac
done
[ -f "$src/host/latest.json" ] || { echo "portal-copy: $src is not staged: npm run stage:portal first" >&2; exit 1; }
[ -f "$portal/build.sh" ] || { echo "portal-copy: $portal is not the Kriya portal (no build.sh)" >&2; exit 1; }
# Check what is copied: every file against its SHA256SUMS.
(cd "$src" && sha256sum -c --quiet SHA256SUMS)
for d in "$src"/host/*/; do (cd "$d" && sha256sum -c --quiet SHA256SUMS); done
keep=${KRIYA_HOST_KEEP:-3}
case $keep in '' | *[!0-9]* | 0*) echo "portal-copy: KRIYA_HOST_KEEP must be a number from 1 (it is '$keep')" >&2; exit 2 ;; esac
semver='^[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*(-[0-9A-Za-z.-]+)?$'
staged=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$src/host/latest.json")
echo "$staged" | grep -Eq "$semver" && [ -d "$src/host/$staged" ] || { echo "portal-copy: $src/host/latest.json names no staged version" >&2; exit 1; }
# The versions already in the portal, newest first (sort -V with a pre-release's '-' as '~': 0.4.10-rc.1 < 0.4.10).
dest=$portal/release/kriya-host
older=""
if [ -d "$dest/host" ]; then
  older=$(cd "$dest/host" && for d in */; do v=${d%/}; [ "$v" != "$staged" ] && echo "$v" | grep -Eq "$semver" && echo "$v"; done |
    sed 's/-/~/' | sort -rV | sed 's/~/-/') || true
fi
kept=""
dropped=""
n=1
for v in $older; do
  if [ "$n" -lt "$keep" ]; then
    (cd "$dest/host/$v" && [ -f SHA256SUMS ] && sha256sum -c --quiet SHA256SUMS) ||
      { echo "portal-copy: $dest/host/$v doesn't match its SHA256SUMS: nothing changed (fix or remove that folder)" >&2; exit 1; }
    kept="$kept host/$v"
    n=$((n + 1))
  else
    dropped="$dropped host/$v"
  fi
done
# Build the new folder beside the old one, then swap: a failure leaves the portal as it was.
next=$portal/release/.kriya-host.next
rm -rf "$next"
mkdir -p "$next"
cp -R "$src/." "$next/"
for k in $kept; do cp -R "$dest/$k" "$next/$k"; done
rm -rf "$dest"
mv "$next" "$dest"
echo "portal-copy: $dest/ ← $src ($(cd "$dest" && find . -type f | wc -l | tr -d ' ') files)"
echo "portal-copy: host/$staged copied;${kept:+ kept$kept;}${dropped:+ dropped$dropped;} latest.json: $staged"
if [ "$build" = 1 ]; then (cd "$portal" && ./build.sh); fi
if [ "$commit" = 1 ]; then
  if [ -n "$(git -C "$portal" status --porcelain -- build.sh firebase.json README.md)" ]; then
    git -C "$portal" commit -q -m "Kriya Host: serve the npx launchers and the kriya-host binaries (release/kriya-host/)" -- build.sh firebase.json README.md
    echo "portal-copy: committed $(git -C "$portal" rev-parse --short HEAD) in $portal (build.sh firebase.json README.md; not pushed, not deployed)"
  else
    echo "portal-copy: nothing to commit in $portal (release/ is not committed there)"
  fi
fi
