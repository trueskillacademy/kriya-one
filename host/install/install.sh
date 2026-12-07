#!/bin/sh
# Kriya Host installer (Linux, macOS). Served by the launchpad at /host/install.sh with its own address filled in:
#   curl -fsSL https://<kriya>/host/install.sh | sh -s -- --join <code> [--name desk] [--root ~/kriya-jobs] [--claude PATH]
#     [--clicker | --clicker-only] [--replace]
# Downloads kriya-host to ~/.kriya-host/bin, joins this machine with the one-time code (it gets its own machine key,
# kept in ~/.kriya-host/config.json, 0600) and installs the user service that keeps it connected. No root needed.
# Without --join it only updates the binary and restarts the service (a machine that already joined).
# KH1, the checked update (Kriya One runs it on a joined machine as a task job; Settings → Machines shows it by hand):
#   … | sh -s -- --portal <portal> --version <v> --sha256 <hex> [--check-token <t> [--wait <s>]]
# downloads kriya-host <v> from the Kriya portal (<portal>/host/<v>/kriya-host-<os>-<arch>), refuses it unless its
# SHA-256 is <hex> (what Kriya One read from the portal's SHA256SUMS) and it says it is <v>, keeps the running binary
# as kriya-host.prev, swaps and restarts the service. With --check-token it then waits (up to --wait s, default 180)
# until Kriya One sees this machine rejoin with <v> (<kriya>/host/update-check/<t>); else the previous binary goes
# back and is restarted. A failure is told to Kriya One (POST {failed}) and ends with exit 1.
# --clicker: this machine also reads a presenter for Kriya; --clicker-only: it does nothing else (a meeting-room PC, the
# laptop at the TV: no jobs, desktop or phone). Neither needs Node.js (npx kriya-clicker.tgz does the same with it).
# With KRIYA_HOST_HOME (another folder than ~/.kriya-host) the service is named after that folder (or KRIYA_HOST_UNIT),
# never the machine's own kriya-host; a service of that name that belongs to another folder is left alone, unless
# --replace.
set -eu
url="__KRIYA_URL__"
join=""
name=""
root=""
claude=""
clicker=""
replace=""
portal=""
version=""
sha256=""
token=""
wait_s=180
while [ $# -gt 0 ]; do
  case "$1" in
    --join) join=$2; shift 2 ;;
    --url) url=$2; shift 2 ;;
    --name) name=$2; shift 2 ;;
    --root) root=$2; shift 2 ;;
    --claude) claude=$2; shift 2 ;;
    --clicker | --clicker-only) clicker=$1; shift ;;
    --replace) replace=--replace; shift ;;
    --portal) portal=$2; shift 2 ;;
    --version) version=$2; shift 2 ;;
    --sha256) sha256=$2; shift 2 ;;
    --check-token) token=$2; shift 2 ;;
    --wait) wait_s=$2; shift 2 ;;
    *) echo "kriya-host install: unknown option $1" >&2; exit 2 ;;
  esac
done
url=${url%/}
portal=${portal%/}
matches() { printf '%s' "$1" | grep -Eq "$2"; }
[ -z "$token" ] || matches "$token" '^[0-9a-f]{32}$' || { echo "kriya-host install: --check-token is 32 hex characters" >&2; exit 2; }
# Kriya One is told why an update failed (the machine's row shows it), then this ends.
fail_update() {
  echo "kriya-host update: $1" >&2
  if [ -n "$token" ]; then
    why=$(printf '%s' "$1" | tr -d '"\134' | tr '\n' ' ' | cut -c1-300)
    curl -fsS --max-time 20 -X POST -H 'content-type: application/json' --data "{\"failed\":\"$why\"}" "$url/host/update-check/$token" >/dev/null 2>&1 || true
  fi
  exit 1
}
if [ -n "$portal" ]; then
  matches "$portal" '^https?://[^[:space:]'"'"'"`;|&$<>]+$' || fail_update "--portal is not an http(s) address"
  matches "$version" '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || fail_update "--portal needs --version <x.y.z>"
  matches "$sha256" '^[0-9a-f]{64}$' || fail_update "--portal needs --sha256 <the binary's SHA-256 from the portal's SHA256SUMS>"
  matches "$wait_s" '^[0-9]{1,4}$' || fail_update "--wait is a number of seconds"
fi
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "kriya-host: $(uname -s) is not supported by this script (Windows: use the PowerShell command)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "kriya-host: no build for $(uname -m)" >&2; exit 1 ;;
esac
[ "$clicker" = --clicker-only ] || command -v tmux >/dev/null 2>&1 || echo "Note: tmux is not installed; jobs need it (sudo apt install tmux / brew install tmux)." >&2
# KRIYA_HOST_HOME: a second Kriya Host beside this machine's own (another Kriya One on it: its join command sets it).
khome="${KRIYA_HOST_HOME:-$HOME/.kriya-host}"
# shellcheck disable=SC2088 # "~/" as typed (quoted in the variable), expanded here
case "$khome" in "~/"*) khome="$HOME/${khome#\~/}" ;; esac
dir="$khome/bin"
mkdir -p "$dir"
chmod 700 "$khome"
if [ -n "$portal" ]; then
  src="$portal/host/$version/kriya-host-$os-$arch"
  echo "Downloading kriya-host $version for $os/$arch from $src"
  curl -fsSL "$src" -o "$dir/kriya-host.new" || { rm -f "$dir/kriya-host.new"; fail_update "the download of kriya-host $version from $src failed"; }
  # Checked before it is ever run: the SHA-256 Kriya One read from the portal's SHA256SUMS.
  if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$dir/kriya-host.new" | cut -d' ' -f1); else got=$(shasum -a 256 "$dir/kriya-host.new" | cut -d' ' -f1); fi
  if [ "$got" != "$sha256" ]; then
    rm -f "$dir/kriya-host.new"
    fail_update "checksum mismatch for kriya-host $version ($os/$arch): expected $sha256, got $got; nothing was installed"
  fi
  echo "kriya-host $version: checksum OK ($got)"
  chmod 755 "$dir/kriya-host.new"
  says=$("$dir/kriya-host.new" version 2>/dev/null | head -n 1) || says=""
  if [ "$says" != "$version" ]; then
    rm -f "$dir/kriya-host.new"
    fail_update "the downloaded kriya-host says ${says:-nothing}, not $version; nothing was installed"
  fi
else
  echo "Downloading kriya-host for $os/$arch from $url"
  curl -fsSL "$url/host/bin/kriya-host-$os-$arch" -o "$dir/kriya-host.new"
  chmod 755 "$dir/kriya-host.new"
fi
# The running binary stays as kriya-host.prev (an update that doesn't come back is rolled back to it).
[ -f "$dir/kriya-host" ] && cp -p "$dir/kriya-host" "$dir/kriya-host.prev"
mv -f "$dir/kriya-host.new" "$dir/kriya-host"
bin="$dir/kriya-host"
if [ -n "$join" ]; then
  set -- join --url "$url" --code "$join" --no-start # the service is (re)started below
  [ -n "$name" ] && set -- "$@" --name "$name"
  [ -n "$root" ] && set -- "$@" --root "$root"
  [ -n "$claude" ] && set -- "$@" --claude "$claude"
  [ -n "$clicker" ] && set -- "$@" "$clicker"
  "$bin" "$@"
elif [ ! -f "$khome/config.json" ]; then
  echo "kriya-host: not joined yet: run this again with --join <code> (Kriya → Settings → Machines → Add machine)" >&2
  exit 1
fi
# shellcheck disable=SC2086 # $replace: empty or one word
"$bin" install-service $replace
sleep 2
"$bin" status
if [ -n "$token" ]; then
  # Health check: Kriya One answers 200 once this machine has rejoined with the new version.
  poll=${KRIYA_UPDATE_POLL_S:-5}
  waited=0
  echo "Waiting up to $wait_s s for Kriya One to see this machine rejoin with $version"
  while :; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url/host/update-check/$token" 2>/dev/null) || true
    if [ "$code" = 200 ]; then
      echo "Kriya One sees this machine: it rejoined with $version."
      exit 0
    fi
    [ "$waited" -ge "$wait_s" ] && break
    sleep "$poll"
    waited=$((waited + poll))
  done
  if [ -f "$dir/kriya-host.prev" ]; then
    mv -f "$dir/kriya-host.prev" "$bin"
    # shellcheck disable=SC2086 # $replace: empty or one word
    "$bin" install-service $replace || true
    fail_update "kriya-host $version did not rejoin within $wait_s s; rolled back to the previous Kriya Host"
  fi
  fail_update "kriya-host $version did not rejoin within $wait_s s (no previous Kriya Host to roll back to)"
fi
if [ -n "$clicker" ]; then
  echo "Next: plug in the presenter and run: $bin clicker learn   (then press any of its buttons)"
fi
