#!/bin/bash
# GH2 · a fake GitHub CLI for test/githubaccount-gh*.test.ts. It is copied next to a `ctl/` folder; the server runs it
# with an environment of its own making (no test variables get through), so everything it is told and everything it
# saw lives in that folder:
#   ctl/mode       "plain" (default: no terminal, as gh 2.45 prints it to a pipe) or "enter" (asks for Enter first)
#   ctl/approve    appears when the user "authorised" on GitHub; ctl/deny when they cancelled there
#   ctl/token      the token the device flow hands out; ctl/logins: "TOKEN LOGIN" lines for --with-token
#   ctl/calls.log  one line per run: uid, GH_CONFIG_DIR, HOME, whether GH_TOKEN/GITHUB_TOKEN were set, the args
# Its output is gh 2.45.0's own (captured from the real binary, see REPORT.md); hosts.yml is written 0600.
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
ctl="$here/ctl"
cfg="${GH_CONFIG_DIR:-$HOME/.config/gh}"
hosts="$cfg/hosts.yml"
echo "$(id -u) GH_CONFIG_DIR=${GH_CONFIG_DIR:-} HOME=$HOME GH_TOKEN=${GH_TOKEN:+set}${GITHUB_TOKEN:+set} :: $*" >>"$ctl/calls.log"

field() { [ -f "$hosts" ] && sed -n "s/^ *$1: //p" "$hosts" | head -1; }
write_hosts() { # token login scopes
  mkdir -p "$cfg"
  printf 'github.com:\n    oauth_token: %s\n    user: %s\n    git_protocol: https\n    scopes: %s\n' "$1" "$2" "$3" >"$hosts"
}
has() { local w="$1"; shift; for a in "$@"; do [ "$a" = "$w" ] && return 0; done; return 1; }

case "$1 $2" in
"auth login")
  if has --with-token "$@"; then
    read -r tok
    case "$tok" in gho_*) ;; *) echo "error validating token: HTTP 401: Bad credentials (https://api.github.com/)" >&2; exit 1 ;; esac
    login="$(awk -v t="$tok" '$1==t{print $2}' "$ctl/logins" 2>/dev/null)"
    write_hosts "$tok" "${login:-asha-k}" "'gist', 'read:org', 'repo'"
    exit 0
  fi
  scopes="'gist', 'read:org', 'repo'"
  prev=""
  for a in "$@"; do [ "$prev" = --scopes ] && scopes="'gist', 'read:org', 'repo', '$a'"; prev="$a"; done
  trap 'echo "killed" >>"$ctl/calls.log"; exit 143' TERM INT HUP
  # gh 2.45 in a terminal on a machine whose git doesn't name gh yet: the "Authenticate Git" prompt, after asking the
  # terminal for the cursor (it waits for ESC[row;colR), as captured on spark-master.
  if [ "$(cat "$ctl/mode" 2>/dev/null)" = gitprompt ]; then
    printf '\033[6n' >&2
    IFS= read -r -d R _ && echo "cursor answered" >>"$ctl/calls.log"
    printf '\033[0;1;92m? \033[0m\033[0;1;99mAuthenticate Git with your GitHub credentials? \033[0m\033[0;39m(Y/n) \033[0m' >&2
    read -r ans && echo "git prompt answered: $ans" >>"$ctl/calls.log"
  fi
  printf '\n! First copy your one-time code: %s\n' "WDJB-MJHT" >&2
  if [ "$(cat "$ctl/mode" 2>/dev/null)" = enter ]; then
    printf 'Press Enter to open github.com in your browser... ' >&2
    read -r _ && echo "enter pressed" >>"$ctl/calls.log"
  else
    printf 'Open this URL to continue in your web browser: https://github.com/login/device\n' >&2
  fi
  for _ in $(seq 1 600); do
    if [ -f "$ctl/approve" ]; then
      write_hosts "$(cat "$ctl/token")" asha-k "$scopes"
      printf '✓ Authentication complete.\n- gh config set -h github.com git_protocol https\n✓ Configured git protocol\n✓ Logged in as asha-k\n' >&2
      exit 0
    fi
    if [ -f "$ctl/deny" ]; then
      printf 'failed to authenticate via web browser: The user has denied your application access. (access_denied)\n' >&2
      exit 1
    fi
    sleep 0.05 &
    wait $!
  done
  echo "failed to authenticate via web browser: expired_token" >&2
  exit 1
  ;;
"auth token")
  t="$(field oauth_token)"
  [ -n "$t" ] || { echo "no oauth token found for github.com" >&2; exit 1; }
  echo "$t"
  ;;
"auth status")
  login="$(field user)"
  [ -n "$login" ] || { echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1; }
  printf 'github.com\n  ✓ Logged in to github.com account %s (%s)\n  - Active account: true\n  - Git operations protocol: https\n  - Token: gho_************************************\n  - Token scopes: %s\n' "$login" "$hosts" "$(field scopes)"
  ;;
"auth logout")
  login="$(field user)"
  [ -n "$login" ] || { echo "not logged in to any hosts" >&2; exit 1; }
  rm -f "$hosts"
  echo "✓ Logged out of github.com account $login" >&2
  ;;
"api user")
  login="$(field user)"
  [ -n "$login" ] || { echo "gh: Requires authentication (HTTP 401)" >&2; exit 1; }
  name="Asha K"; [ "$login" = asha-k ] || name="Dev Terminal"
  printf '{"login":"%s","id":1,"name":"%s","type":"User"}\n' "$login" "$name"
  ;;
*)
  echo "fake gh: unknown command: $*" >&2
  exit 2
  ;;
esac
