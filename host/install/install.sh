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
# NAT-HOST3 (0.5.1): without KRIYA_HOST_HOME, the Kriya Host folder is the one already joined to this Kriya (an update
# or a re-join in place), else ~/.kriya-host when it is free; when ~/.kriya-host is joined to ANOTHER Kriya, that join
# is left alone and this Kriya gets a folder and service of its own: ~/.kriya-host-<host>-<port>, as kriya-host join
# names it. And a Kriya One that serves no Kriya Host downloads of its own (the native installs) gets the official
# binary from the Kriya portal (<portal>/host/<v>/), refused unless its SHA-256 is the one in the portal's SHA256SUMS.
# HOST-UPD1 (0.5.9): an update that is cut off (sleep, lost network, a service that doesn't start, a kill, a restart of
# the computer) always ends finished or rolled back, and Kriya One hears which. From the swap until the verdict
# <folder>/update.json says what is under way: this script goes back by itself on any failure, and when it is killed the
# Kriya Host it installed takes over (host/updateguard.go). A report that can't be sent waits for the network, then for
# the next connect.
# HOST-UPD2 (0.5.10): an update started by Kriya One (its task job hwupd…) acts on the Kriya Host that runs that job, its
# folder and its service, not on one guessed from config files; when that folder's settings name another Kriya, it stops
# before any change and says so. An update never makes a new folder, and every early end of it is told to Kriya One. A join
# over a Kriya Host joined to another address is refused unless KRIYA_HOST_HOME_EXPLICIT=1.
# All of it is one { } block: a script that arrives only in part runs nothing.
{
set -eu
url="__KRIYA_URL__"
# Filled in by Kriya One when it serves this script: the Kriya portal and its own version (the Kriya Host to fetch).
dl_portal="__KRIYA_PORTAL__"
dl_version="__KRIYA_HOST_VERSION__"
join=""
name=""
root=""
claude=""
clicker=""
apps=""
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
    --apps-only) apps=$1; shift ;; # only apps made in Kriya are put here (Kriya's Mac program uses it)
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
die() { # a checked update (--check-token) tells Kriya One too
  [ -z "$token" ] || fail_update "$1"
  echo "kriya-host install: $1" >&2
  exit 1
}
VERSION_RE='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
URL_RE='^https?://[^[:space:]'"'"'"`;|&$<>]+$'
[ -z "$token" ] || matches "$token" '^[0-9a-f]{32}$' || { echo "kriya-host install: --check-token is 32 hex characters" >&2; exit 2; }
# Kriya One is told why an update failed (the machine's row shows it), then this ends. Without a connection the reason
# is kept in update.json and sent again until it arrives (at most KRIYA_UPDATE_REPORT_S, 25 min; then Kriya Host sends
# it when it connects, or Kriya One reads it from this job).
poll=${KRIYA_UPDATE_POLL_S:-5}
journal="" from="" swapped=""
clean() { printf '%s' "$1" | tr -d '"\134' | tr '\n\t' '  ' | tr -d '\000-\037' | cut -c1-300; }
note_state() { # note_state STATE [REASON]
  [ -n "$journal" ] || return 0
  printf '{"state":"%s","from":"%s","to":"%s","token":"%s","pid":%s,"reason":"%s"}\n' "$1" "$from" "$version" "$token" "$$" "$(clean "${2:-}")" >"$journal.tmp" && chmod 600 "$journal.tmp" && mv -f "$journal.tmp" "$journal"
}
fail_update() {
  swapped=""
  echo "kriya-host update: $1" >&2 || true
  [ -n "$token" ] || { [ -z "$journal" ] || rm -f "$journal"; exit 1; }
  note_state failed "$1" || true
  tried=0
  while :; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 10 --max-time 20 -X POST -H 'content-type: application/json' --data "{\"failed\":\"$(clean "$1")\"}" "$url/host/update-check/$token" 2>/dev/null) || true
    case "$code" in
      '' | 000 | 5??) ;;
      *) [ -z "$journal" ] || rm -f "$journal"; exit 1 ;;
    esac
    [ "$tried" -lt "${KRIYA_UPDATE_REPORT_S:-1500}" ] || break
    [ "$tried" -gt 0 ] || echo "Kriya One can't be reached to say so: trying again until it can" >&2 || true
    sleep "$poll"
    tried=$((tried + poll))
  done
  exit 1
}
# download URL FILE: a stalled or cut-off connection is tried again, never waited for forever.
download() {
  n=0
  while :; do
    ! curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time "${KRIYA_STALL_S:-60}" "$1" -o "$2" || return 0
    n=$((n + 1))
    [ "$n" -lt 4 ] || return 1
    sleep "$poll"
  done
}
if [ -n "$portal" ]; then
  matches "$portal" "$URL_RE" || fail_update "--portal is not an http(s) address"
  matches "$version" "$VERSION_RE" || fail_update "--portal needs --version <x.y.z>"
  matches "$sha256" '^[0-9a-f]{64}$' || fail_update "--portal needs --sha256 <the binary's SHA-256 from the portal's SHA256SUMS>"
  matches "$wait_s" '^[0-9]{1,4}$' || fail_update "--wait is a number of seconds"
fi
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) die "$(uname -s) is not supported by this script (Windows: use the PowerShell command)" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "no build for $(uname -m)" ;;
esac
[ "$clicker" = --clicker-only ] || [ -n "$apps" ] || command -v tmux >/dev/null 2>&1 || echo "Note: tmux is not installed; jobs need it (sudo apt install tmux / brew install tmux)." >&2
# KRIYA_HOST_HOME: a second Kriya Host beside this machine's own (another Kriya One on it: its join command sets it).
# Without it (NAT-HOST3): the folder already joined to this Kriya; else ~/.kriya-host when it is free; else (it is
# joined to another Kriya) one of this Kriya's own, so that join, its key and its service are left alone.
# NAT-HOST6: the key wherever it is in the file (a config.json on one line printed an empty address).
cfg_str() { { tr -d '\r\n' <"$2"; } 2>/dev/null | grep -o '"'"$1"'"[[:space:]]*:[[:space:]]*"[^"]*"' | head -n 1 | sed 's/^.*:[[:space:]]*"\([^"]*\)"$/\1/'; }
cfg_url() { cfg_str url "$1" | sed 's#/*$##'; }
cfg_live() { [ -f "$1" ] && grep -Eq '"key"[[:space:]]*:[[:space:]]*"[^"]' "$1" && ! grep -Eq '"revoked"[[:space:]]*:[[:space:]]*true' "$1"; }
# url_slug: "https://Big-Box.tail1.ts.net:18850/x" → "big-box-18850" (the first label and the port; kriya-host's urlSlug).
url_slug() {
  h=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed 's#^[a-z]*://##; s#[/?\#].*$##')
  port=""
  case "$h" in
    *\]) ;;
    *:*) port=${h##*:}; h=${h%:*} ;;
  esac
  h=$(printf '%s' "$h" | tr -d '[]')
  matches "$h" '^[0-9.]+$|:' || h=${h%%.*}
  s=$(printf '%s' "$h-$port" | sed 's/[^a-z0-9][^a-z0-9]*/-/g; s/^-*//; s/-*$//' | cut -c1-40)
  printf '%s' "${s:-other}"
}
# cfg_shown: the address as shown to people (no sign-in in it).
cfg_shown() { cfg_url "$1" | sed 's#//[^/@]*@#//#' | cut -c1-80; }
# HOST-UPD2: Kriya One's own update job (HW_STATE=<folder>/jobs/hwupd…, every Kriya Host since 0.5.0): that folder, and
# the service its config.json names, whatever the command or the other folders say. Only those jobs: a host worker that
# tries this script out in a job of its own must not reach the Kriya Host it runs on.
upd_home=""
if [ -z "$join" ]; then
  case "${HW_STATE:-}" in /*/jobs/hwupd*) upd_home=${HW_STATE%/jobs/hwupd*} ;; esac
fi
if [ -n "$upd_home" ]; then
  unset KRIYA_HOST_HOME KRIYA_HOST_UNIT KRIYA_HOST_LAUNCHPAD_HEAL
  if [ "$upd_home" != "$HOME/.kriya-host" ]; then
    KRIYA_HOST_HOME=$upd_home
    KRIYA_HOST_LAUNCHPAD_HEAL=off # as below: only the machine's own Kriya Host heals the launchpad
    export KRIYA_HOST_HOME KRIYA_HOST_LAUNCHPAD_HEAL
  fi
elif [ -z "${KRIYA_HOST_HOME:-}" ] && [ -z "${KRIYA_HOST_UNIT:-}" ]; then
  own=""
  for c in "$HOME/.kriya-host/config.json" "$HOME"/.kriya-host-*/config.json; do
    if cfg_live "$c" && [ "$(cfg_url "$c")" = "$url" ]; then
      own=${c%/config.json}
      break
    fi
  done
  if [ "$own" = "$HOME/.kriya-host" ] || { [ -z "$own" ] && ! cfg_live "$HOME/.kriya-host/config.json"; }; then
    : # the machine's own folder: a first join, or this Kriya's (an update or re-join in place)
  elif [ -n "$own" ]; then
    echo "Using the Kriya Host already joined to $url: $own (~/.kriya-host belongs to another Kriya and is left alone)."
    [ -n "$root" ] || root=$(cfg_str root "$own/config.json")
    KRIYA_HOST_HOME=$own
  elif [ -z "$join" ]; then
    die "this computer is not joined to $url yet (its Kriya Host belongs to $(cfg_shown "$HOME/.kriya-host/config.json")): run this again with --join <code> (Kriya → Settings → Machines → Add machine)"
  else
    slug=$(url_slug "$url")
    own="$HOME/.kriya-host-$slug"
    if cfg_live "$own/config.json"; then
      die "$own is joined to $(cfg_url "$own/config.json") already; name a folder of its own for $url: KRIYA_HOST_HOME=~/.kriya-host-<name> KRIYA_HOST_UNIT=kriya-host-<name> (before sh)"
    fi
    echo "This machine's Kriya Host (~/.kriya-host) is joined to $(cfg_url "$HOME/.kriya-host/config.json") already: it is left alone."
    echo "$url gets a Kriya Host of its own: $own (service kriya-host-$slug, jobs in ~/kriya-jobs-$slug unless --root)."
    echo "Later kriya-host commands for it: KRIYA_HOST_HOME=$own KRIYA_HOST_UNIT=kriya-host-$slug kriya-host status"
    [ -n "$root" ] || root="$HOME/kriya-jobs-$slug"
    KRIYA_HOST_HOME=$own
    KRIYA_HOST_UNIT="kriya-host-$slug"
    export KRIYA_HOST_UNIT
  fi
  if [ -n "${KRIYA_HOST_HOME:-}" ]; then
    export KRIYA_HOST_HOME
    KRIYA_HOST_LAUNCHPAD_HEAL=${KRIYA_HOST_LAUNCHPAD_HEAL:-off} # the machine's own Kriya Host heals the launchpad, if any
    export KRIYA_HOST_LAUNCHPAD_HEAL
  fi
fi
khome="${KRIYA_HOST_HOME:-$HOME/.kriya-host}"
# shellcheck disable=SC2088 # "~/" as typed (quoted in the variable), expanded here
case "$khome" in "~/"*) khome="$HOME/${khome#\~/}" ;; esac
# NAT-SEC5: inside a Kriya Host job (HW_STATE=<its folder>/jobs/<job>, or KRIYA_HOST_JOB_HOME), a join is refused when
# it would act on the Kriya Host running that job (a KRIYA_HOST_HOME the job inherited): it would replace that
# Kriya Host's key, config and service. A folder of its own (a test Kriya Host) or KRIYA_HOST_HOME_EXPLICIT=1 joins;
# an update without --join (KH1, run as a task job of that Kriya Host) goes on.
job_home=""
case "${HW_STATE:-}" in /*/jobs/*) job_home=${HW_STATE%/jobs/*} ;; esac
[ -n "$job_home" ] || job_home=${KRIYA_HOST_JOB_HOME:-}
if [ -n "$join" ] && [ -n "$job_home" ] && [ "${KRIYA_HOST_HOME_EXPLICIT:-}" != 1 ]; then
  real_dir() { (cd "$1" 2>/dev/null && pwd -P) || printf '%s' "$1"; }
  if [ "$(real_dir "$khome")" = "$(real_dir "$job_home")" ]; then
    die "this runs inside a job of the Kriya Host in $job_home: joining here would replace that Kriya Host's key, config and service. For a separate Kriya Host (a test one) set KRIYA_HOST_HOME to a folder of its own (and KRIYA_HOST_UNIT); to re-join this one on purpose, set KRIYA_HOST_HOME_EXPLICIT=1"
  fi
fi
cfg="$khome/config.json"
if [ -n "$join" ]; then
  # HOST-UPD2: nor over a Kriya Host joined to another Kriya, in a job or not (a test with an inherited KRIYA_HOST_HOME).
  if [ "${KRIYA_HOST_HOME_EXPLICIT:-}" != 1 ] && cfg_live "$cfg" && [ "$(cfg_url "$cfg")" != "$url" ]; then
    die "the Kriya Host in $khome is joined to $(cfg_shown "$cfg"): joining $url here would replace its key and settings. For another Kriya set KRIYA_HOST_HOME to a folder of its own (and KRIYA_HOST_UNIT); if your Kriya's address changed, or to replace that join on purpose, set KRIYA_HOST_HOME_EXPLICIT=1"
  fi
else
  # Before any change: a restart with another Kriya's settings, or with none, would lose this computer.
  again="Nothing was changed. This computer must be joined again: in Kriya, Settings, Devices, Machines, Add machine"
  if [ -n "$upd_home$token" ] && [ -n "$(cfg_url "$cfg")" ] && [ "$(cfg_url "$cfg")" != "$url" ]; then
    echo "The settings file is $cfg. To join in the same folder, put KRIYA_HOST_HOME=$khome KRIYA_HOST_HOME_EXPLICIT=1 before sh in the join command." >&2
    fail_update "this computer's Kriya Host settings name another address ($(cfg_shown "$cfg")), not $url. $again"
  fi
  [ -z "$upd_home" ] || cfg_live "$cfg" || fail_update "this computer's Kriya Host settings are missing, incomplete or of a removed machine. $again"
  [ -f "$cfg" ] || die "not joined yet: run this again with --join <code> (Kriya → Settings → Machines → Add machine)"
fi
dir="$khome/bin"
mkdir -p "$dir" || die "$dir can't be made"
chmod 700 "$khome" || die "$khome can't be changed"
if [ -z "$join" ]; then
  journal="$khome/update.json"
  # One update at a time (an update.json older than two hours is a leftover, whatever its pid is now).
  if [ -f "$journal" ] && [ -n "$(find "$journal" -mmin -120 2>/dev/null)" ]; then
    other=$(sed -n 's/.*"pid":\([0-9]*\).*/\1/p' "$journal")
    if [ -n "$other" ] && [ "$other" != "$$" ] && kill -0 "$other" 2>/dev/null; then
      journal=""
      fail_update "another update of this Kriya Host is running (process $other)"
    fi
  fi
fi
fetched=""
if [ -z "$portal" ]; then
  echo "Downloading kriya-host for $os/$arch from $url"
  if curl -fsSL --connect-timeout 20 --speed-limit 1024 --speed-time 60 "$url/host/bin/kriya-host-$os-$arch" -o "$dir/kriya-host.new" 2>/dev/null; then
    chmod 755 "$dir/kriya-host.new"
    fetched=1
  else
    rm -f "$dir/kriya-host.new"
    # NAT-HOST3: no download of its own here (a native Kriya One): the official Kriya Host from the Kriya portal, for
    # this Kriya One's version, else the portal's latest; checked below against the portal's SHA256SUMS.
    matches "$dl_portal" "$URL_RE" || dl_portal=https://getkriya.in
    dl_portal=${dl_portal%/}
    echo "$url has no Kriya Host download of its own: getting the official one from $dl_portal (checked against its SHA256SUMS)"
    sums=""
    if matches "$dl_version" "$VERSION_RE"; then sums=$(curl -fsSL "$dl_portal/host/$dl_version/SHA256SUMS" 2>/dev/null) || sums=""; fi
    if [ -z "$sums" ]; then
      dl_version=$(curl -fsSL "$dl_portal/host/latest.json" 2>/dev/null | tr -d '\n' | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p') || dl_version=""
      matches "$dl_version" "$VERSION_RE" || die "can't find a Kriya Host on $dl_portal ($dl_portal/host/latest.json); with Node.js: npx -y $dl_portal/kriya-host.tgz join $url <code>"
      sums=$(curl -fsSL "$dl_portal/host/$dl_version/SHA256SUMS") || die "can't read $dl_portal/host/$dl_version/SHA256SUMS"
    fi
    sha256=$(printf '%s\n' "$sums" | awk -v f="kriya-host-$os-$arch" '($2 == f || $2 == "*" f) && $1 ~ /^[0-9a-f]+$/ && length($1) == 64 { print $1; exit }')
    [ -n "$sha256" ] || die "$dl_portal/host/$dl_version/SHA256SUMS lists no kriya-host-$os-$arch"
    portal=$dl_portal
    version=$dl_version
  fi
fi
if [ -z "$fetched" ]; then
  src="$portal/host/$version/kriya-host-$os-$arch"
  echo "Downloading kriya-host $version for $os/$arch from $src"
  download "$src" "$dir/kriya-host.new" || { rm -f "$dir/kriya-host.new"; fail_update "the download of kriya-host $version from $src failed; nothing was changed"; }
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
fi
# The running binary stays as kriya-host.prev (an update that doesn't come back is rolled back to it). Copied beside it
# first: half a copy never counts. After an update that was cut off, kriya-host may be one that never proved itself: then
# the .prev that is there stays the one to go back to.
unproven=""
[ -z "$journal" ] || ! grep -Eq '"state":"(swapping|waiting|rolling-back)"' "$journal" 2>/dev/null || unproven=1
if [ -f "$dir/kriya-host" ]; then
  if [ -z "$unproven" ] || ! "$dir/kriya-host.prev" version >/dev/null 2>&1; then
    { cp -p "$dir/kriya-host" "$dir/kriya-host.prev.tmp" && mv -f "$dir/kriya-host.prev.tmp" "$dir/kriya-host.prev"; } ||
      { rm -f "$dir/kriya-host.prev.tmp" "$dir/kriya-host.new"; fail_update "the running Kriya Host could not be kept (is the disk full?): nothing was changed"; }
  fi
  [ -z "$journal" ] || from=$("$dir/kriya-host.prev" version 2>/dev/null | head -n 1 | tr -cd '0-9A-Za-z.+-') || from=""
fi
# start_service: install-service, tried again (on a Mac the old service can still be stopping when the new one starts).
start_service() {
  n=0
  while :; do
    # shellcheck disable=SC2086 # $replace: empty or one word
    if "$dir/kriya-host" install-service $replace; then return 0; fi
    n=$((n + 1))
    [ "$n" -lt "${KRIYA_UPDATE_START_TRIES:-4}" ] || return 1
    sleep "$poll"
  done
}
# roll_back WHY: the previous Kriya Host again, and Kriya One told.
roll_back() {
  swapped=""
  [ -f "$dir/kriya-host.prev" ] || fail_update "$1 (no previous Kriya Host to roll back to)"
  note_state rolling-back "$1"
  mv -f "$dir/kriya-host.prev" "$dir/kriya-host"
  start_service || fail_update "$1; the previous Kriya Host is back, but its service did not start: run this on that computer: $dir/kriya-host start"
  fail_update "$1; rolled back to the previous Kriya Host"
}
# Whatever ends this script between the swap and the verdict: back to the previous one.
if [ -n "$journal" ]; then
  trap '[ -z "$swapped" ] || roll_back "the update to kriya-host ${version:-} was interrupted"' EXIT
  trap 'exit 1' HUP INT TERM
  trap '' PIPE # the job that reads this output may be gone: the update still ends properly
  note_state swapping || fail_update "$khome can't be written to: nothing was changed"
  swapped=1
fi
mv -f "$dir/kriya-host.new" "$dir/kriya-host"
bin="$dir/kriya-host"
if [ -n "$join" ]; then
  set -- join --url "$url" --code "$join" --no-start # the service is (re)started below
  [ -n "$name" ] && set -- "$@" --name "$name"
  [ -n "$root" ] && set -- "$@" --root "$root"
  [ -n "$claude" ] && set -- "$@" --claude "$claude"
  [ -n "$clicker" ] && set -- "$@" "$clicker"
  [ -n "$apps" ] && set -- "$@" "$apps"
  "$bin" "$@"
fi
if [ -n "$journal" ]; then
  start_service || roll_back "the service did not start with kriya-host ${version:-(new)}"
else
  # shellcheck disable=SC2086 # $replace: empty or one word
  "$bin" install-service $replace
fi
sleep 2
"$bin" status || echo "kriya-host status failed (see above)" >&2
if [ -n "$token" ]; then
  # Health check: Kriya One answers 200 once this machine has rejoined with the new version. Only the time in which Kriya
  # One can be reached counts: without a network (a laptop that slept) the new Kriya Host can't have rejoined yet.
  note_state waiting || true
  waited=0 offline=0
  echo "Waiting up to $wait_s s for Kriya One to see this machine rejoin with $version"
  while :; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url/host/update-check/$token" 2>/dev/null) || true
    case "$code" in
      200)
        swapped=""
        [ -z "$journal" ] || rm -f "$journal"
        echo "Kriya One sees this machine: it rejoined with $version."
        exit 0 ;;
      '' | 000 | 5??) offline=$((offline + poll)) ;;
      *) waited=$((waited + poll)) ;;
    esac
    [ "$waited" -le "$wait_s" ] || roll_back "kriya-host $version did not rejoin within $wait_s s"
    [ "$offline" -le "${KRIYA_UPDATE_OFFLINE_S:-1800}" ] || roll_back "Kriya One could not be reached for $((offline / 60)) min after the update to kriya-host $version"
    sleep "$poll"
  done
fi
swapped=""
[ -z "$journal" ] || rm -f "$journal"
if [ -n "$clicker" ]; then
  echo "Next: plug in the presenter and run: $bin clicker learn   (then press any of its buttons)"
fi
exit 0
}
