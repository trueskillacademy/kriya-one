#!/usr/bin/env bash
# Kriya One release live checks (docs/RELEASING.md step 11), after the publish, on throwaways of this machine. Each
# throwaway has its own HOME, KRIYA_DIR, name and port, and pulls anonymously (its own empty DOCKER_CONFIG); it is
# uninstalled with --purge at the end, whatever happened. Never touches another Kriya One here.
#   scripts/release-live.sh --version X.Y.Z --out DIR [--steps MABC] [--previous X.Y.Z] [--portal URL]
#                           [--image REF] [--index sha256:...] [--port N]
#   M  the published tags: an anonymous manifest inspect of :X.Y.Z and :latest, on the image and every mirror
#      (release-identity.json), the same index digest everywhere (--index: and that one)
#   A  a fresh install: the portal's install.sh (checked against its SHA256SUMS) | sh, anonymous pull, /healthz says
#      X.Y.Z, setup without a code, the password signs in, a wrong one is refused
#   B  an update: the previous version's install.sh (its GitHub Release asset) with :<previous>, set up, a marker
#      file; then the portal's install.sh again: X.Y.Z, the marker, the password and the setup kept
#   C  one real chat turn (optional): a throwaway with a model, a message, an answer. The model, one of:
#        LIVE_MODELS: local models to try, "URL|MODEL URL|MODEL …" in order: the first that answers (URL/health,
#          URL/v1/models or URL/models) is used as it is; none is ever started or stopped. None answering: a SKIP.
#        LIVE_MODEL_URL (+ LIVE_MODEL): a local model (Anthropic- or OpenAI-compatible, as the installer's --model-url).
#          Not answering (LIVE_MODEL_HEALTH, default LIVE_MODEL_URL/models): LIVE_MODEL_START is run to start it for
#          the test (waits LIVE_MODEL_WAIT s, default 900) and LIVE_MODEL_STOP stops it after. A model that was
#          already running is used as it is and never stopped.
#        LIVE_CLAUDE_CREDENTIALS: a Claude test account's .credentials.json, copied into the throwaway's
#          /home/agent/.claude (never printed; removed with the throwaway).
#      Neither: "SKIP C chat turn: no model: ..." (a skip, not a failure), so the report says why there was no chat.
# LIVE_ENV (default ~/.config/kriya-one/release-live.env): settings kept on the release machine, not in this repo (e.g.
#   its LIVE_MODELS; scripts/release-live.env.example), read when the file is there. The environment still wins.
# --image: the image the installs use (default <image>/kriya-one:latest for A, the release's for C); a staging tag
# for a pre-publish run (docs/RELEASING.md "Honest download numbers"), with LIVE_DOCKER_CONFIG: a docker config
# folder signed in to read it (default: an empty one, so the public pulls are anonymous, as a user's).
# Every registry operation (manifest GET, pull, an install or update that pulls) is a line in DIR/pulls.tsv:
#   node scripts/release-pulls.mjs DIR/pulls.tsv   → the lines for the release report.
# Output: DIR/live.log (also on stdout), DIR/<step>-*.log; the last line is "RESULT pass=N fail=N skip=N".
# shellcheck disable=SC2319 # `[ … ]; ok NAME $?`: the $? of that check, on purpose (the pattern of every step)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(dirname "$HERE")
VERSION="" OUT="" STEPS="MABC" PREV="" PORTAL="" IMAGE_ARG="" INDEX="" PORT=18877
while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --steps) STEPS=$2; shift 2 ;;
    --previous) PREV=$2; shift 2 ;;
    --portal) PORTAL=$2; shift 2 ;;
    --image) IMAGE_ARG=$2; shift 2 ;;
    --index) INDEX=$2; shift 2 ;;
    --port) PORT=$2; shift 2 ;;
    -h|--help) sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "release-live: unknown option $1 (--help)" >&2; exit 2 ;;
  esac
done
[ -n "$VERSION" ] && [ -n "$OUT" ] || { echo "release-live: --version X.Y.Z and --out DIR are needed (--help)" >&2; exit 2; }
mkdir -p "$OUT" "$OUT/anon"
DCFG=${LIVE_DOCKER_CONFIG:-$OUT/anon}
LEDGER="$OUT/pulls.tsv"
[ -f "$LEDGER" ] || printf '# when\tkind\tref\tstep\n' > "$LEDGER"
exec > >(tee -a "$OUT/live.log") 2>&1
LIVE_ENV=${LIVE_ENV:-$HOME/.config/kriya-one/release-live.env}
# shellcheck disable=SC1090 # the release machine's own settings (LIVE_X=${LIVE_X:-…} lines)
if [ -f "$LIVE_ENV" ]; then echo "release-live: settings from $LIVE_ENV"; . "$LIVE_ENV"; fi

idf() { node -e 'const j=require(process.argv[1]); const k=process.argv[2]; console.log(Array.isArray(j[k]) ? j[k].join(" ") : (j[k] ?? ""))' "$REPO/release-identity.json" "$1"; }
OWNER=$(idf image) MIRRORS=$(idf mirrors) REPOURL=$(idf repo)
PORTAL=${PORTAL:-$(idf portal)}
PUBLIC="$OWNER/kriya-one"

pass=0 fail=0 skip=0
ok() { if [ "$2" = 0 ]; then pass=$((pass + 1)); echo "PASS $1"; else fail=$((fail + 1)); echo "FAIL $1 ${3:-}"; fi; }
skipped() { skip=$((skip + 1)); echo "SKIP $1"; }
# ledger KIND REF STEP -- COMMAND...: one line in the ledger, then the command (its exit code).
ledger() { _k=$1 _r=$2 _s=$3; shift 4; printf '%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$_k" "$_r" "$_s" >> "$LEDGER"; "$@"; }
# pulled LOG REF STEP: an install or update that pulled (its log says "Pulling"): one pull in the ledger.
pulled() { grep -q 'Pulling ' "$1" 2>/dev/null && printf '%s\tpull\t%s\t%s\n' "$(date -u +%FT%TZ)" "$2" "$3" >> "$LEDGER"; return 0; }
ienv() { env HOME="$1/home" KRIYA_DIR="$1/kriya" DOCKER_CONFIG="$DCFG" DISPLAY= WAYLAND_DISPLAY= XDG_CONFIG_HOME= XDG_DATA_HOME= SHELL=/bin/bash PATH="$1/home/.local/bin:$PATH" "${@:2}"; }
redact() { sed -E 's/(setup code[^:]*: )\S+/\1[redacted]/Ig; s/(code=)[A-Za-z0-9-]+/\1[redacted]/g'; }
health() { for _ in $(seq 120); do curl -fs "http://localhost:$1/healthz" > "$2" 2>/dev/null && grep -q "\"version\":\"$3" "$2" && return 0; sleep 2; done; return 1; }
trial() { node "$HERE/release-live-trial.mjs" "http://localhost:$1" "$2" "$3" "$4"; }
# answers URL: the model server at URL answers (URL/health, URL/v1/models or URL/models); prints the one that did.
answers() { for _p in /health /v1/models /models; do curl -fs -m 5 -o /dev/null "${1%/}$_p" && { echo "${1%/}$_p"; return 0; }; done; return 1; }

# The throwaways made here, and a model started here: removed / stopped at the end, whatever happened.
MADE=() STARTED_MODEL=0
cleanup() {
  for _t in ${MADE[@]+"${MADE[@]}"}; do
    # DIR|IMAGE|NAME
    IFS='|' read -r _d _img _n <<< "$_t"
    # KRIYA_ONE_PURGE=1: the data too (install.sh has no --purge; kriya-one uninstall --purge sets the same).
    ienv "$_d" env KRIYA_ONE_PURGE=1 sh "$_d/install.sh" --uninstall --name "$_n" --yes > "$_d/uninstall.log" 2>&1 \
      || { docker rm -f "kriya-one-$_n" > /dev/null 2>&1; docker network rm "kriya-one-$_n" > /dev/null 2>&1; }
    docker ps -a --format '{{.Names}}' | grep -E "^kriya-one-$_n-old-" | xargs -r docker rm -f > /dev/null 2>&1
    # Files the container made as its own user: removed by a throwaway container of the same (local) image.
    [ ! -d "$_d/kriya/$_n" ] || docker run --rm --network none --user 0 --entrypoint rm -v "$_d/kriya:/x" "$_img" -rf "/x/$_n" > /dev/null 2>&1
    rm -f "$_d/trial/pw" "$_d/trial/cookie"
    if [ -d "$_d/kriya/$_n" ]; then echo "cleanup: $_n removed, but $_d/kriya/$_n is still there (remove it by hand)"
    else echo "cleanup: $_n removed (data purged)"; fi
  done
  if [ "$STARTED_MODEL" = 1 ] && [ -n "${LIVE_MODEL_STOP:-}" ]; then
    sh -c "$LIVE_MODEL_STOP" > "$OUT/C-model-stop.log" 2>&1 && echo "cleanup: the model started for the test is stopped" || echo "cleanup: LIVE_MODEL_STOP failed (see C-model-stop.log)"
  fi
  [ ! -s "$LEDGER" ] || node "$HERE/release-pulls.mjs" "$LEDGER" > "$OUT/pulls.txt" 2>&1 || true
}
trap 'cleanup' EXIT

# The portal's install.sh, checked against the portal's SHA256SUMS: into DIR/install.sh.
portal_installer() {
  curl -fsSL "$PORTAL/install.sh" -o "$1/install.sh" || return 1
  [ "$(sha256sum < "$1/install.sh" | cut -c1-64)" = "$(curl -fsSL "$PORTAL/SHA256SUMS" | awk '$2=="install.sh"{print $1}')" ]
}

if [[ $STEPS == *M* ]]; then
  echo "== M: the published tags (anonymous manifest inspect)"
  _first=""
  for _o in $OWNER $MIRRORS; do
    for _t in "$VERSION" latest; do
      _d=$(ledger manifest "$_o/kriya-one:$_t" "M manifest inspect" -- env DOCKER_CONFIG="$DCFG" docker buildx imagetools inspect "$_o/kriya-one:$_t" --format '{{json .Manifest}}' 2>/dev/null | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{try{console.log(JSON.parse(s).digest)}catch{}})')
      echo "M $_o/kriya-one:$_t = ${_d:-?}"
      [ -n "$_first" ] || _first=$_d
      [ -n "$_d" ] && [ "$_d" = "$_first" ] && { [ -z "$INDEX" ] || [ "$_d" = "$INDEX" ]; }; ok "M $_o/kriya-one:$_t is the release's index" $?
    done
  done
  INDEX=${INDEX:-$_first}
fi

if [[ $STEPS == *A* ]]; then
  echo "== A: a fresh install from $PORTAL"
  D=$OUT/A N=livefresh P=$PORT; mkdir -p "$D/home" "$D/kriya"
  portal_installer "$D"; ok "A install.sh matches $PORTAL/SHA256SUMS" $?
  IMG=${IMAGE_ARG:-$PUBLIC:latest}
  MADE+=("$D|$IMG|$N")
  ienv "$D" sh "$D/install.sh" --name "$N" --port "$P" --image "$IMG" --yes --no-open --no-shortcut 2>&1 | redact > "$D/install.log"; ok "A install exit 0" "${PIPESTATUS[0]}"
  pulled "$D/install.log" "$IMG" "A fresh install"
  if [ -n "$INDEX" ]; then docker image inspect "$IMG" --format '{{join .RepoDigests " "}}' 2>/dev/null | grep -q "@$INDEX"; ok "A pulled the release's index $INDEX" $?; fi
  health "$P" "$D/healthz.json" "$VERSION"; ok "A /healthz says $VERSION" $? "$(head -c 200 "$D/healthz.json" 2>/dev/null)"
  trial "$P" "kriya-one-$N" "$D/trial" setup,login,badlogin > "$D/trial.log" 2>&1; ok "A setup without a code, the password signs in, a wrong one is refused" $? "$(tail -3 "$D/trial.log")"
fi

if [[ $STEPS == *B* ]]; then
  echo "== B: an update from ${PREV:-the previous version}"
  if [ -z "$PREV" ]; then skipped "B update: no --previous X.Y.Z"
  else
    D=$OUT/B N=liveupdate P=$((PORT + 2)); mkdir -p "$D/home" "$D/kriya"
    curl -fsSL "https://$REPOURL/releases/download/v$PREV/install.sh" -o "$D/install-prev.sh"; ok "B v$PREV's install.sh (its Release asset)" $?
    cp "$D/install-prev.sh" "$D/install.sh"
    MADE+=("$D|$PUBLIC:$PREV|$N")
    ienv "$D" env KRIYA_ONE_DOWNLOAD=http://127.0.0.1:9 sh "$D/install-prev.sh" --name "$N" --port "$P" --image "$PUBLIC:$PREV" --yes --no-open --no-shortcut 2>&1 | redact > "$D/install-prev.log"; ok "B $PREV install" "${PIPESTATUS[0]}"
    pulled "$D/install-prev.log" "$PUBLIC:$PREV" "B $PREV install"
    health "$P" "$D/healthz-before.json" "$PREV"; ok "B /healthz says $PREV before" $?
    trial "$P" "kriya-one-$N" "$D/trial" setup > "$D/trial-setup.log" 2>&1; ok "B $PREV set up" $?
    echo "marker-$(date +%s)" > "$D/marker"; docker exec -i "kriya-one-$N" sh -c 'cat > /agent/live-marker.txt' < "$D/marker"
    portal_installer "$D"; ok "B the portal's install.sh matches its SHA256SUMS" $?
    ienv "$D" sh "$D/install.sh" --name "$N" --yes --no-open --no-shortcut ${IMAGE_ARG:+--image "$IMAGE_ARG"} 2>&1 | redact > "$D/install-live.log"; ok "B the portal's install.sh again: exit 0" "${PIPESTATUS[0]}"
    pulled "$D/install-live.log" "${IMAGE_ARG:-$PUBLIC:latest}" "B update"
    health "$P" "$D/healthz-after.json" "$VERSION"; ok "B /healthz says $VERSION after the update" $?
    [ "$(docker exec "kriya-one-$N" cat /agent/live-marker.txt 2>/dev/null)" = "$(cat "$D/marker")" ]; ok "B the data is kept (marker)" $?
    trial "$P" "kriya-one-$N" "$D/trial" login,badlogin > "$D/trial-after.log" 2>&1; ok "B the password still signs in, a wrong one is refused" $?
    _st=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:$P/setup" -H 'sec-fetch-mode: navigate' -H 'sec-fetch-dest: document')
    [[ $_st == 30* ]]; ok "B setup is not asked again (/setup → $_st)" $?
  fi
fi

if [[ $STEPS == *C* ]]; then
  echo "== C: one real chat turn"
  # LIVE_MODELS (when no LIVE_MODEL_URL is given): the first that answers; never started.
  _none=""
  if [ -z "${LIVE_MODEL_URL:-}" ] && [ -n "${LIVE_MODELS:-}" ]; then
    _tried=()
    for _c in $LIVE_MODELS; do
      _u=${_c%%|*} _n=""; [ "$_u" = "$_c" ] || _n=${_c#*|}
      _tried+=("$_u")
      if _h=$(answers "$_u"); then
        LIVE_MODEL_URL=$_u LIVE_MODEL=$_n LIVE_MODEL_HEALTH=$_h LIVE_MODEL_START=""
        echo "C the model: $_u (${_n:-its default}), the first of LIVE_MODELS that answers (used as it is, never started or stopped)"
        break
      fi
      echo "C $_u (${_n:-its default}) doesn't answer"
    done
    [ -n "${LIVE_MODEL_URL:-}" ] || _none="${_tried[*]}"
  fi
  if [ -n "$_none" ]; then
    skipped "C chat turn: no model of LIVE_MODELS answers ($_none)"
  elif [ -z "${LIVE_MODEL_URL:-}" ] && [ -z "${LIVE_CLAUDE_CREDENTIALS:-}" ]; then
    skipped "C chat turn: no model: set LIVE_MODELS (local models to try, the first that answers), LIVE_MODEL_URL (a local model, with LIVE_MODEL_START/LIVE_MODEL_STOP to start it for the test and stop it after) or LIVE_CLAUDE_CREDENTIALS (a Claude test account)"
  else
    C_OK=1
    if [ -n "${LIVE_MODEL_URL:-}" ]; then
      _h=${LIVE_MODEL_HEALTH:-${LIVE_MODEL_URL%/}/models}
      if curl -fs -m 5 -o /dev/null "$_h"; then echo "C the model answers at $_h: used as it is (not stopped after)"
      elif [ -n "${LIVE_MODEL_START:-}" ]; then
        echo "C starting the model for the test (LIVE_MODEL_START); it is stopped after"
        STARTED_MODEL=1
        sh -c "$LIVE_MODEL_START" > "$OUT/C-model-start.log" 2>&1
        _w=0; until curl -fs -m 5 -o /dev/null "$_h"; do _w=$((_w + 5)); [ $_w -lt "${LIVE_MODEL_WAIT:-900}" ] || break; sleep 5; done
        curl -fs -m 5 -o /dev/null "$_h"; ok "C the model is up ($_h, ${_w} s)" $? || C_OK=0
      else skipped "C chat turn: the model at $_h doesn't answer and there is no LIVE_MODEL_START"; C_OK=0
      fi
    fi
    if [ $C_OK = 1 ]; then
      D=$OUT/C N=livechat P=$((PORT + 4)); mkdir -p "$D/home" "$D/kriya"
      # The portal's install.sh (A's copy when A ran: already checked), else this checkout's.
      cp "$OUT/A/install.sh" "$D/install.sh" 2>/dev/null || portal_installer "$D" || { echo "C the portal's install.sh: not used (unreachable or no match); this checkout's"; cp "$REPO/deploy/one/install.sh" "$D/install.sh"; }
      IMG=${IMAGE_ARG:-$PUBLIC:$VERSION}
      MADE+=("$D|$IMG|$N")
      _m=(); [ -z "${LIVE_MODEL_URL:-}" ] || _m=(--model-url "$LIVE_MODEL_URL" ${LIVE_MODEL:+--model "$LIVE_MODEL"})
      ienv "$D" env KRIYA_ONE_DOWNLOAD="$PORTAL" sh "$D/install.sh" --name "$N" --port "$P" --image "$IMG" --yes --no-open --no-shortcut "${_m[@]}" 2>&1 | redact > "$D/install.log"; ok "C install ($IMG${LIVE_MODEL_URL:+, the model at $LIVE_MODEL_URL})" "${PIPESTATUS[0]}"
      pulled "$D/install.log" "$IMG" "C chat install"
      health "$P" "$D/healthz.json" "$VERSION"; ok "C /healthz says $VERSION" $?
      if [ -n "${LIVE_CLAUDE_CREDENTIALS:-}" ] && [ -z "${LIVE_MODEL_URL:-}" ]; then
        docker exec "kriya-one-$N" mkdir -p /home/agent/.claude \
          && docker cp "$LIVE_CLAUDE_CREDENTIALS" "kriya-one-$N:/home/agent/.claude/.credentials.json" \
          && docker exec -u 0 "kriya-one-$N" sh -c 'chown -R "$(stat -c %u:%g /home/agent)" /home/agent/.claude && chmod 600 /home/agent/.claude/.credentials.json'
        ok "C the Claude test account's login copied in" $?
      fi
      trial "$P" "kriya-one-$N" "$D/trial" setup,chat > "$D/trial.log" 2>&1; _c=$?
      grep -E 'engine chosen|chat reply|FAIL' "$D/trial.log" | sed 's/^/C /'
      ok "C one real chat turn: a message and the assistant's answer" $_c "$(tail -2 "$D/trial.log")"
    fi
  fi
fi

echo "ledger: $(($(wc -l < "$LEDGER") - 1)) registry operations in $LEDGER (node scripts/release-pulls.mjs $LEDGER)"
echo "RESULT pass=$pass fail=$fail skip=$skip"
[ "$fail" = 0 ]
