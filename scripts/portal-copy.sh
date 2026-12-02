#!/bin/sh
# Put Kriya Host's portal files (npm run stage:portal → dist/portal/) into the Kriya portal checkout, where its
# ./build.sh picks them up (release/kriya-host/ → .deploy/: /kriya-host.tgz, /kriya-clicker.tgz, /host/…, and the
# tarballs' lines added to /SHA256SUMS). release/ is never committed in the portal (its .gitignore). --commit makes a
# LOCAL commit of the portal files that serve Kriya Host (build.sh, firebase.json, README.md) when they have changes,
# and of nothing else: other work in progress there stays as it is. No push, no deploy. See docs/KRIYA-HOST-NPX.md.
#   scripts/portal-copy.sh [--commit] [--build] [PORTAL_DIR]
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
rm -rf "$portal/release/kriya-host"
mkdir -p "$portal/release/kriya-host"
cp -R "$src/." "$portal/release/kriya-host/"
echo "portal-copy: $portal/release/kriya-host/ ← $src ($(cd "$portal/release/kriya-host" && find . -type f | wc -l | tr -d ' ') files)"
if [ "$build" = 1 ]; then (cd "$portal" && ./build.sh); fi
if [ "$commit" = 1 ]; then
  if [ -n "$(git -C "$portal" status --porcelain -- build.sh firebase.json README.md)" ]; then
    git -C "$portal" commit -q -m "Kriya Host: serve the npx launchers and the kriya-host binaries (release/kriya-host/)" -- build.sh firebase.json README.md
    echo "portal-copy: committed $(git -C "$portal" rev-parse --short HEAD) in $portal (build.sh firebase.json README.md; not pushed, not deployed)"
  else
    echo "portal-copy: nothing to commit in $portal (release/ is not committed there)"
  fi
fi
