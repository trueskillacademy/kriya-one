#!/bin/sh
# Fill the Kriya portal checkout's release/kriya/ (the installers, the control app, CHANGELOG, SHA256SUMS) from this
# repository, through the portal's own scripts. Nothing is uploaded or deployed: then the portal's ./build.sh checks
# every checksum and ./deploy.sh publishes (a separate, approved step; docs/RELEASING.md).
#   scripts/portal.sh stage [PORTAL_DIR]       from this checkout: deploy/one/{install.sh,install.ps1,reach.sh}, CHANGELOG.md
#                                              and dist/panel/ (sh deploy/one/panel/build.sh) → the portal's stage-local.sh
#   scripts/portal.sh fetch TAG [PORTAL_DIR]   from this repository's GitHub Release TAG (vX.Y.Z) → its fetch-release.sh
#                                              (the repository: "repo" in release-identity.json)
#   scripts/portal.sh host [PORTAL_DIR]        Kriya Host's launchers and binaries: npm run stage:portal, then
#                                              scripts/portal-copy.sh (the portal's release/kriya-host/)
# PORTAL_DIR: default $KRIYA_PORTAL_DIR, else ../kriya-portal next to this checkout.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
cmd=${1:-}; [ $# -gt 0 ] && shift
case $cmd in
  fetch) tag=${1:?usage: scripts/portal.sh fetch vX.Y.Z [PORTAL_DIR]}; shift ;;
  stage|host) ;;
  *) echo "usage: scripts/portal.sh stage|fetch TAG|host [PORTAL_DIR]" >&2; exit 2 ;;
esac
portal=${1:-${KRIYA_PORTAL_DIR:-$here/../kriya-portal}}
[ -f "$portal/build.sh" ] || { echo "portal: $portal is not the Kriya portal (no build.sh)" >&2; exit 1; }
repo=$(node -p "require('$here/release-identity.json').repo.replace(/^github\.com\//, '')")
case $cmd in
  stage)
    [ -f "$here/dist/panel/SHA256SUMS" ] || sh "$here/deploy/one/panel/build.sh" "$here/dist/panel"
    KRIYA_ONE_DIR="$here/deploy/one" KRIYA_PANEL_DIR="$here/dist/panel" "$portal/scripts/stage-local.sh" ;;
  fetch)
    KRIYA_REPO="$repo" "$portal/scripts/fetch-release.sh" "$tag" ;;
  host)
    node "$here/scripts/portal-stage.mjs"
    KRIYA_PORTAL_DIR="$portal" sh "$here/scripts/portal-copy.sh" ;;
esac
