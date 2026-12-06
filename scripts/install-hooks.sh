#!/bin/sh
# Install the pre-push guard (docs/CI.md): a push to main, or of a tag, goes only when `npm run ci:local` passed for
# that exact commit (scripts/ci-local.mjs stamps <git common dir>/kriya-ci-local/<sha> on a clean, complete pass).
# Other branches push freely. One install covers every worktree of the clone.
#   scripts/install-hooks.sh              install (an existing pre-push hook that isn't ours is left alone: --force
#                                         replaces it, keeping it as pre-push.bak-<time>)
#   scripts/install-hooks.sh --uninstall  remove ours
# Push without the check, once: KRIYA_PUSH_WITHOUT_CI=1 git push …
set -eu
cd "$(dirname "$0")/.."
hooks=$(git rev-parse --git-path hooks)
case $hooks in /*) ;; *) hooks=$(pwd)/$hooks ;; esac
hook=$hooks/pre-push
mark='# kriya: ci:local pre-push guard'

if [ "${1:-}" = --uninstall ]; then
  if [ -f "$hook" ] && grep -q "$mark" "$hook"; then rm -f "$hook" && echo "removed $hook"; else echo "no kriya pre-push hook in $hooks"; fi
  exit 0
fi
if [ -f "$hook" ] && ! grep -q "$mark" "$hook"; then
  if [ "${1:-}" != --force ]; then
    echo "$hook exists and is not the kriya hook: left as it is (--force replaces it, keeping a copy)" >&2
    exit 1
  fi
  mv "$hook" "$hook.bak-$(date +%Y%m%d%H%M%S)"
fi
mkdir -p "$hooks"
cat > "$hook" <<'EOF'
#!/bin/sh
# kriya: ci:local pre-push guard (installed by scripts/install-hooks.sh; docs/CI.md)
# main and tags only go out when `npm run ci:local` passed for that commit. Override once: KRIYA_PUSH_WITHOUT_CI=1.
if [ "${KRIYA_PUSH_WITHOUT_CI:-}" = 1 ]; then
  echo "pre-push: KRIYA_PUSH_WITHOUT_CI=1: not checking ci:local" >&2
  exit 0
fi
stamps=$(git rev-parse --git-common-dir)/kriya-ci-local
zero=0000000000000000000000000000000000000000
fail=0
while read -r local_ref local_sha remote_ref remote_sha; do
  case $remote_ref in
    refs/heads/main | refs/tags/*) ;;
    *) continue ;;
  esac
  [ "$local_sha" = "$zero" ] && continue # a delete
  sha=$(git rev-parse --verify --quiet "$local_sha^{commit}") || sha=$local_sha
  if [ ! -f "$stamps/$sha" ]; then
    echo "pre-push: $local_ref → $remote_ref: npm run ci:local has not passed for $sha" >&2
    fail=1
  fi
  # A placeholder pin (scripts/release-pins.mjs) never goes to main or a tag, stamped or not.
  if git show "$sha:server/voicemodels.ts" 2>/dev/null | sed 's://.*$::' | grep -Eq "['\"\`]REPLACE_WITH_[A-Z0-9_]*['\"\`]"; then
    echo "pre-push: $local_ref → $remote_ref: server/voicemodels.ts still pins REPLACE_WITH_… (put the published repo's commit SHA there)" >&2
    fail=1
  fi
  # A release tag goes with docs/LICENSES-IN-IMAGE.md generated from that release's images (its header says VERSION).
  case $remote_ref in
    refs/tags/v*)
      if ! node "$(git rev-parse --show-toplevel)/scripts/licenses-in-image.mjs" --check --ref "$sha" >&2; then fail=1; fi
      ;;
  esac
  : "$remote_sha"
done
if [ "$fail" = 1 ]; then
  echo "pre-push: run \`npm run ci:local\` on that commit (a clean tree), or push with KRIYA_PUSH_WITHOUT_CI=1" >&2
  exit 1
fi
exit 0
EOF
chmod +x "$hook"
echo "installed $hook (main and tags need a ci:local pass for the pushed commit; KRIYA_PUSH_WITHOUT_CI=1 skips it)"
