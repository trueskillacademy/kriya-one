#!/bin/sh
# Kriya Host installer (Linux, macOS). Served by the launchpad at /host/install.sh with its own address filled in:
#   curl -fsSL https://<kriya>/host/install.sh | sh -s -- --join <code> [--name desk] [--root ~/kriya-jobs] [--claude PATH]
#     [--clicker | --clicker-only] [--replace]
# Downloads kriya-host to ~/.kriya-host/bin, joins this machine with the one-time code (it gets its own machine key,
# kept in ~/.kriya-host/config.json, 0600) and installs the user service that keeps it connected. No root needed.
# Without --join it only updates the binary and restarts the service (a machine that already joined).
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
while [ $# -gt 0 ]; do
  case "$1" in
    --join) join=$2; shift 2 ;;
    --url) url=$2; shift 2 ;;
    --name) name=$2; shift 2 ;;
    --root) root=$2; shift 2 ;;
    --claude) claude=$2; shift 2 ;;
    --clicker | --clicker-only) clicker=$1; shift ;;
    --replace) replace=--replace; shift ;;
    *) echo "kriya-host install: unknown option $1" >&2; exit 2 ;;
  esac
done
url=${url%/}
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
echo "Downloading kriya-host for $os/$arch from $url"
curl -fsSL "$url/host/bin/kriya-host-$os-$arch" -o "$dir/kriya-host.new"
chmod 755 "$dir/kriya-host.new"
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
if [ -n "$clicker" ]; then
  echo "Next: plug in the presenter and run: $bin clicker learn   (then press any of its buttons)"
fi
