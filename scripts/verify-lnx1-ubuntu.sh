#!/bin/sh
# NAT-LNX1b · the real check of Kriya's Linux sandbox fix on a DEFAULT Ubuntu 24.04+ desktop (AppArmor restricts
# unprivileged user namespaces there; the fix shipped in 0.5.0: kriya-native.sh sandbox-enable).
# Run it as YOUR user (not with sudo in front): it calls sudo itself for the two steps that need root, so the
# probes before and after run as you, the way Kriya runs its sandbox.
#   sh scripts/verify-lnx1-ubuntu.sh                       check, enable (asks for your password), check again
#   sh scripts/verify-lnx1-ubuntu.sh --disable-after       … then sandbox-disable and check the system is as before
#   sh scripts/verify-lnx1-ubuntu.sh --app-root DIR        the Kriya app to use (default: ~/Kriya/app/current, else this checkout)
#   sh scripts/verify-lnx1-ubuntu.sh --no-sudo             only the checks that need no root (nothing changes)
# It prints PASS / FAIL / INFO lines and a summary, and writes them to ./lnx1-verify-<host-free timestamp>.log.
# Exit 0: every check passed. Nothing else on the computer changes: only Kriya's own bwrap copy
# (/usr/local/libexec/kriya-one/bwrap) and its profile (/etc/apparmor.d/kriya-bwrap), which --disable-after removes.
set -u

APP_ROOT="" DISABLE_AFTER=0 NO_SUDO=0
while [ $# -gt 0 ]; do
  case "$1" in
    --app-root) APP_ROOT="${2:?--app-root DIR}"; shift 2 ;;
    --disable-after) DISABLE_AFTER=1; shift ;;
    --no-sudo) NO_SUDO=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" != 0 ] || { echo "Run this as your own user, not root: it uses sudo itself where root is needed." >&2; exit 2; }
if [ -z "$APP_ROOT" ]; then
  if [ -f "$HOME/Kriya/app/current/deploy/one/kriya-native.sh" ]; then APP_ROOT="$HOME/Kriya/app/current"
  else APP_ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P); fi
fi
NATIVE="$APP_ROOT/deploy/one/kriya-native.sh"
[ -f "$NATIVE" ] || { echo "no Kriya app at $APP_ROOT (pass --app-root DIR)" >&2; exit 2; }

LOG="$(pwd)/lnx1-verify-$(date -u +%Y%m%dT%H%M%SZ).log"
: >"$LOG"
FAILS=0 PASSES=0
out() { printf '%s\n' "$*" | tee -a "$LOG"; }
pass() { PASSES=$((PASSES + 1)); out "PASS  $*"; }
fail() { FAILS=$((FAILS + 1)); out "FAIL  $*"; }
info() { out "INFO  $*"; }

KRIYA_BWRAP=/usr/local/libexec/kriya-one/bwrap
PROFILE=/etc/apparmor.d/kriya-bwrap
SYSCTL=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
probe() { "$1" --ro-bind / / true 2>&1 | tail -n 1; }
probe_ok() { "$1" --ro-bind / / true >/dev/null 2>&1; }

out "== Kriya One · NAT-LNX1b sandbox check ($(date -u +%FT%TZ))"
info "app: $APP_ROOT ($(cat "$APP_ROOT/VERSION" 2>/dev/null || echo '?'))"
PRETTY_NAME=$(sed -n 's/^PRETTY_NAME="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' /etc/os-release 2>/dev/null) && info "system: ${PRETTY_NAME:-?}, kernel $(uname -r), $(uname -m)"
SYS=$(tr -d ' \n' <"$SYSCTL" 2>/dev/null || echo none)
info "kernel.apparmor_restrict_unprivileged_userns = $SYS"
SYSBWRAP=$(command -v bwrap || true)
[ -n "$SYSBWRAP" ] && pass "bubblewrap is installed ($SYSBWRAP)" || fail "bubblewrap is not installed: sudo apt install bubblewrap"

# 1. Before: what a default Ubuntu desktop does, and what Kriya says about it.
out "-- before"
if [ "$SYS" = 1 ]; then
  pass "this is the restricted case (a default Ubuntu 24.04+ desktop)"
else
  info "the restriction is off here ($SYS): the fix is not needed; the steps still run, but this is not the founder's case"
fi
if [ -n "$SYSBWRAP" ]; then
  if probe_ok "$SYSBWRAP"; then info "the system bwrap starts as you (no restriction in effect)"
  else info "the system bwrap is blocked as you: $(probe "$SYSBWRAP")"; fi
fi
sh "$NATIVE" sandbox-status 2>&1 | sed 's/^/        /' | tee -a "$LOG"
SETUP=$(sh "$NATIVE" sandbox-setup </dev/null 2>&1)
printf '%s\n' "$SETUP" | sed 's/^/        /' >>"$LOG"
if [ "$SYS" = 1 ] && ! probe_ok "${SYSBWRAP:-/nonexistent}"; then
  printf '%s\n' "$SETUP" | grep -q 'sandbox-enable' && pass "sandbox-setup explains it and prints the exact command (sudo sh … sandbox-enable)" ||
    fail "sandbox-setup did not print the sandbox-enable command"
fi
[ "$NO_SUDO" = 0 ] || { out "-- --no-sudo: stopping before the root steps"; out "== $PASSES passed, $FAILS failed · $LOG"; [ "$FAILS" = 0 ]; exit $?; }

# 2. The fix, exactly as the setup step / docs/install.md tell the user.
out "-- sudo sh $NATIVE sandbox-enable"
if sudo sh "$NATIVE" sandbox-enable 2>&1 | tee -a "$LOG"; then pass "sandbox-enable finished"; else fail "sandbox-enable failed (see above)"; fi

# 3. After: Kriya's copy works as you, nothing else was opened.
out "-- after"
if [ -f "$KRIYA_BWRAP" ] && [ "$(stat -c %u "$KRIYA_BWRAP")" = 0 ] && [ "$(stat -c %u "$(dirname "$KRIYA_BWRAP")")" = 0 ]; then
  case "$(stat -c %a "$KRIYA_BWRAP")" in *[2367]?|*[2367]) fail "$KRIYA_BWRAP is writable by group/others ($(stat -c %a "$KRIYA_BWRAP"))" ;; *) pass "Kriya's bwrap copy is root-owned and not writable by others ($KRIYA_BWRAP, $(stat -c %a "$KRIYA_BWRAP"))" ;; esac
else fail "Kriya's bwrap copy is missing or not root-owned: $KRIYA_BWRAP"; fi
if [ -f "$PROFILE" ] && grep -q "profile kriya-bwrap $KRIYA_BWRAP" "$PROFILE" && grep -Eq '^[[:space:]]*userns,' "$PROFILE"; then pass "the AppArmor profile names only that copy and allows userns ($PROFILE)"
else fail "the AppArmor profile is missing or not Kriya's: $PROFILE"; fi
if sudo grep -q '^kriya-bwrap ' /sys/kernel/security/apparmor/profiles 2>/dev/null; then pass "the profile is loaded (kriya-bwrap in the kernel's list)"
else fail "the profile is not loaded (sudo apparmor_parser -r $PROFILE)"; fi
if probe_ok "$KRIYA_BWRAP"; then pass "Kriya's bwrap starts its sandbox as you"
else fail "Kriya's bwrap still fails as you: $(probe "$KRIYA_BWRAP")"; fi
if [ "$SYS" = 1 ] && [ -n "$SYSBWRAP" ]; then
  if probe_ok "$SYSBWRAP"; then fail "the system bwrap now starts too: the fix opened more than Kriya's copy"
  else pass "the system bwrap stays restricted (only Kriya's copy was allowed)"; fi
fi
ST=$(sh "$NATIVE" sandbox-status 2>&1)
printf '%s\n' "$ST" | sed 's/^/        /' | tee -a "$LOG"
# A running Kriya One: its own check (Settings → Check again) through its API would need the panel's login; the
# probe above is the same one its guard runs (nativeguard.ts probeBwrap with Kriya's bwrap).
for _env in "$HOME"/Kriya/*/kriya-one.env; do
  [ -f "$_env" ] || continue
  _port=$(sed -n 's/^KRIYA_ONE_PORT=["'\'']*\([0-9]*\).*/\1/p' "$_env" | head -1)
  [ -n "$_port" ] || continue
  _h=$(curl -fsS -m 3 "http://127.0.0.1:$_port/healthz" 2>/dev/null || true)
  [ -z "$_h" ] || info "Kriya One on port $_port answers: open it, Settings → Security & logins → Protection → Check again, then send \"hi\" (a reply = PASS by eye)"
done

# 4. Optional: the way back.
if [ "$DISABLE_AFTER" = 1 ]; then
  out "-- sudo sh $NATIVE sandbox-disable"
  sudo sh "$NATIVE" sandbox-disable 2>&1 | tee -a "$LOG"
  [ ! -e "$PROFILE" ] && [ ! -e "$KRIYA_BWRAP" ] && pass "sandbox-disable removed the profile and the copy" || fail "sandbox-disable left $PROFILE or $KRIYA_BWRAP behind"
  if [ "$SYS" = 1 ] && [ -n "$SYSBWRAP" ]; then probe_ok "$SYSBWRAP" && fail "the system bwrap starts after disable" || pass "after disable the restriction is as before"; fi
fi
out "== $PASSES passed, $FAILS failed · log: $LOG"
[ "$FAILS" = 0 ]
