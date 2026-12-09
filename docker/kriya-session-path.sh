# shellcheck shell=sh
# Kriya (SEC-PATH, 0.4.17): the image's PATH is root's folders only (docker/agent.Dockerfile). A login shell of the
# assistant's own user (docker exec -u agent … bash -l, su - agent) gets the sessions' PATH, its own folders first, as
# the server gives the sessions (UPA_SESSION_PATH). root, upa and everyone else keep the system's.
if [ -n "${UPA_SESSION_PATH:-}" ] && [ "$(/usr/bin/id -un 2>/dev/null)" = agent ]; then
  PATH=$UPA_SESSION_PATH
  export PATH
fi
