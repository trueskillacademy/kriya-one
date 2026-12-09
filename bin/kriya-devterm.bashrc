# Kriya One's developer terminal (server/devterm.ts): the shell's start-up file (bash --rcfile). The shell runs as the
# assistant's own user (agent), without the command jail, in its home (a Docker volume: sign-ins and tools there are
# kept across updates). Root is not given to it: Ubuntu packages go through Kriya's installer, which is the one root
# command this user may run (sudo upa-install apt …) and which installs them again after every update.
# (bash itself reads /etc/bash.bashrc first, as for any interactive shell.)
[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"
# SB1's package folder, as the assistant's commands get it (jail/explain.go packageEnv): pip --user and npm -g go to
# ~/.packages (in the home volume: kept after updates), never into the engines' ~/.npm-global. Set here, not by the
# server: sudo drops PYTHONUSERBASE on the way to this user.
export NPM_CONFIG_PREFIX="$HOME/.packages" npm_config_prefix="$HOME/.packages" PYTHONUSERBASE="$HOME/.packages" PIP_BREAK_SYSTEM_PACKAGES=1

# apt and apt-get (with or without sudo): install → `sudo upa-install apt`; update needs nothing (the installer
# refreshes the lists itself); search, show, list, policy run as they are (no root needed).
__kriya_apt() {
  local tool=$1 sub=${2:-}
  shift 2 2>/dev/null || shift
  case "$sub" in
    install)
      local pkgs=() a
      for a in "$@"; do case "$a" in -*) ;; *) pkgs+=("$a") ;; esac; done
      if [ ${#pkgs[@]} -eq 0 ]; then echo "Which package? apt install <name>"; return 2; fi
      if ! command -v upa-install >/dev/null 2>&1; then
        echo "This Kriya One has no package installer (upa-install): it isn't running in the Kriya One image." >&2
        return 1
      fi
      command sudo -n upa-install apt "${pkgs[@]}"
      ;;
    update) echo "Nothing to do: apt install refreshes the package lists itself." ;;
    upgrade | full-upgrade | dist-upgrade)
      echo "Kriya One's system packages are upgraded with Kriya One itself (Settings → Version). apt install <name> adds a package." ;;
    remove | purge | autoremove | reinstall)
      echo "Not here: Kriya One keeps the packages you add (sudo upa-install list) and installs them again after each update." >&2
      return 2 ;;
    *) command "$tool" "$sub" "$@" ;;
  esac
}
apt() { __kriya_apt apt "$@"; }
apt-get() { __kriya_apt apt-get "$@"; }
# Other sudo commands: only what this user may run without a password (sudo upa-install …); there is none to type.
sudo() {
  case "${1:-}" in
    apt | apt-get) __kriya_apt "$@" ;;
    *)
      if command sudo -n -l "$@" >/dev/null 2>&1; then command sudo -n "$@"; return; fi
      echo "This terminal has no root and no sudo password: Ubuntu packages go in with apt install <name>; see Help → Developer terminal." >&2
      return 1 ;;
  esac
}

PS1='\[\e[1;35m\]kriya-terminal\[\e[0m\] \[\e[1;34m\]\w\[\e[0m\] \$ '
printf '\e[2mDeveloper terminal: not limited by the command jail. It closes after %s minutes without use.\n' "${KRIYA_DEVTERM_IDLE_MIN:-30}"
printf 'apt install <name>: an Ubuntu package, kept after updates. Your own tools: ~/.packages/bin.\e[0m\n'
