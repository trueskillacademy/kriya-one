# shellcheck shell=sh
# NAT-D1 · the .deb's prerm (remove) and postrm (purge) take this function in (scripts/package-linux-native.sh):
# local mode writes a systemd --user unit per instance, ~/.config/systemd/user/kriya-one-<name>.service, enabled. Once
# the package is removed it would run from a folder that is gone, so every user's unit of THIS package (one that runs
# /opt/kriya-one) is stopped and disabled: through that user's systemd when it runs (systemctl --user -M <user>@, else
# runuser), and its .wants links removed in any case (a user who is not logged in). The unit file stays (it is skipped
# while its app is missing: ConditionPathExists) and so does the data in ~/Kriya; a Kriya from the one-line installer
# (~/Kriya/app) is not this package's and is left alone. Plain POSIX sh, run as root; it never fails the removal.
# KRIYA_DEB_PASSWD / KRIYA_DEB_RUN_USER: another passwd file / runtime folder (the tests).
kriya_deb_user_units() {
  _kdu_run=${KRIYA_DEB_RUN_USER:-/run/user}
  { if [ -n "${KRIYA_DEB_PASSWD:-}" ]; then cat "$KRIYA_DEB_PASSWD"; else getent passwd; fi; } 2>/dev/null |
    while IFS=: read -r _kdu_user _kdu_x _kdu_uid _kdu_gid _kdu_gecos _kdu_home _kdu_shell; do
      [ -n "$_kdu_home" ] && [ "$_kdu_home" != / ] && [ -d "$_kdu_home/.config/systemd/user" ] || continue
      for _kdu_f in "$_kdu_home"/.config/systemd/user/kriya-one-*.service; do
        [ -f "$_kdu_f" ] && grep -qF '/opt/kriya-one/' "$_kdu_f" 2>/dev/null || continue
        _kdu_n=${_kdu_f##*/}
        if [ -d "$_kdu_run/$_kdu_uid/systemd" ]; then
          timeout 30 systemctl --user -M "$_kdu_user@" disable --now "$_kdu_n" >/dev/null 2>&1 ||
            timeout 30 runuser -u "$_kdu_user" -- env XDG_RUNTIME_DIR="$_kdu_run/$_kdu_uid" systemctl --user disable --now "$_kdu_n" >/dev/null 2>&1 ||
            true
        fi
        for _kdu_w in "$_kdu_home"/.config/systemd/user/*.wants/"$_kdu_n"; do
          if [ -L "$_kdu_w" ]; then rm -f "$_kdu_w" || true; fi
        done
        echo "Kriya One: stopped and disabled $_kdu_n for $_kdu_user (its data in ~/Kriya stays)" >&2
      done
    done
  return 0
}
