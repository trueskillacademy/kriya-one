# Kriya One's developer terminal (server/devterm.ts): interactive shell start-up file (bash --rcfile).
# Runs directly in the user's account on this computer.
# shellcheck source=/dev/null
[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"

PS1='\[\e[1;35m\]kriya-terminal\[\e[0m\] \[\e[1;34m\]\w\[\e[0m\] \$ '
printf '\e[2mDeveloper terminal: runs commands in your account on this computer. Closes after %s minutes without use.\e[0m\n' "${KRIYA_DEVTERM_IDLE_MIN:-30}"
