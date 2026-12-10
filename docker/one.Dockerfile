# Kriya One (docs/kriya-one/): the agent image in KRIYA_MODE=one, one self-contained container with no launchpad. Its
# first run (http://localhost:8810/setup) sets the password, the name and brand, the agent engine and its sign-in
# (Claude Code, Codex or Antigravity) and the voice servers (server/one.ts). Claude Code and Antigravity's CLI are
# installed on first use (not shipped: server/engineinstall.ts). Built on the agent image of the same commit:
#   docker/build-one.sh                       (builds both: kriya-agent:one-base, then kriya-one:local)
#   docker build -f docker/one.Dockerfile --build-arg BASE=<agent image> -t kriya-one:local .
# (the repository is the context; docker/one.Dockerfile.dockerignore lets in only what this file copies).
ARG BASE=kriya-agent:one-base
ARG GO_IMAGE=golang:1.26-alpine

# Kriya Host (server/onehosts.ts, server/hosts/): the kriya-host program for every OS and architecture, which Kriya One serves
# at /host/bin/ for Settings → Machines → Add a machine. Go cross-compiles, so this stage runs on the builder's own
# platform. KRIYA_HOST_TARGETS="linux/amd64 linux/arm64" builds fewer (each is about 12 MB).
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS hostbuild
WORKDIR /src
COPY host/ ./
ARG KRIYA_HOST_VERSION=dev
ARG KRIYA_HOST_TARGETS="linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64 windows/arm64"
RUN KRIYA_HOST_VERSION=$KRIYA_HOST_VERSION KRIYA_HOST_TARGETS="$KRIYA_HOST_TARGETS" GOFLAGS=-buildvcs=false sh build.sh /out

# SEC1 · the command jail (jail/, docker/jail/): kriya-jail, a static Go program (Landlock + seccomp, no root, no cgo),
# cross-compiled for the image's platform.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS jailbuild
WORKDIR /src
COPY jail/ ./
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} GOFLAGS=-buildvcs=false go build -trimpath -ldflags="-s -w" -o /out/kriya-jail .

FROM ${BASE}
ARG KRIYA_VERSION=dev
ARG KRIYA_REVISION=unknown

# The engines' CLIs (docs/kriya-one/ENGINE-CLIS.md, 0.4.8-rc.3). Only open-source ones are in the image:
# - Codex (@openai/codex, Apache-2.0, its platform binary too): here, pinned per platform; keep CODEX_VERSION equal to
#   server/codexproto.ts (test/one.test.ts checks). npm picks the platform package (@openai/codex-linux-<arch>); its voice
#   host (~45 MB, for Codex's interactive voice mode) is left out: Kriya runs only `codex exec`, `codex login` and
#   `codex logout`. Into /usr/local, not the image's NPM_CONFIG_PREFIX (/home/agent/.npm-global: the home volume, which
#   hides the image's copy).
# - Claude Code (@anthropic-ai/claude-code) and Google's Antigravity CLI (agy) are proprietary: NOT in the image (the
#   base is built with WITH_CLAUDE_CODE=0; this layer fails if either is there). Kriya One installs them on first use, at
#   the pinned versions (server/claudecode.ts, server/agyproto.ts), into the home volume: ~/.npm-global/bin/claude and
#   ~/.local/bin/agy (server/engineinstall.ts).
ARG CODEX_VERSION=0.166.0
ARG AGY_VERSION=1.5.16
RUN set -e; \
    if [ -e /usr/local/lib/node_modules/@anthropic-ai/claude-code ] || command -v claude || command -v agy; then \
      echo "the Kriya One base must not carry Claude Code or agy (build it with --build-arg WITH_CLAUDE_CODE=0)"; exit 1; fi; \
    NPM_CONFIG_PREFIX=/usr/local npm install -g --no-audit --no-fund @openai/codex@${CODEX_VERSION}; \
    npm cache clean --force; rm -rf /root/.npm; \
    find /usr/local/lib/node_modules/@openai -type d -path '*/codex-resources/voice' -prune -exec rm -rf {} +; \
    codex --version

# Modern Web Guidance (developer.chrome.com/docs/modern-web-guidance, Google Chrome's web-platform guides for coding
# agents): its CLI in /usr/local (search, retrieve, legacy-scan; no dependencies, works offline, Node 22+), and its skill
# as a bundled Kriya skill (docker/mwg-skill.mjs → templates/skills/modern-web-guidance, copied into the data volume on
# the first start: server/skills.ts installBundled), which is how all three engines get it (docs/SKILLS.md): Claude
# Code as kriya:modern-web-guidance (--plugin-dir), Codex from .agents/skills, Antigravity from the list in GEMINI.md.
# Pinned: the npm tarball of MWG_VERSION, checked against its sha512 (the hex of the registry's dist.integrity:
# `npm view modern-web-guidance@<version> dist.integrity | cut -d- -f2 | base64 -d | xxd -p -c 256`). Its telemetry is
# off (DISABLE_TELEMETRY=1, the base image's; server/safeenv.ts passes it to the sessions).
ARG MWG_VERSION=1.0.3
ARG MWG_SHA512=5fd5ffe0c2f5e51d39c3c918a9cdbdc7c87672d94aa9cccb40e79350b9cf20ce604e9bee622d2c844e23ab5340b0c809990699357ff61c0817a6372369f20eae
RUN set -e; \
    curl -fsSL -o /tmp/mwg.tgz "https://registry.npmjs.org/modern-web-guidance/-/modern-web-guidance-${MWG_VERSION}.tgz"; \
    echo "${MWG_SHA512}  /tmp/mwg.tgz" | sha512sum -c --quiet -; \
    NPM_CONFIG_PREFIX=/usr/local npm install -g --no-audit --no-fund --ignore-scripts /tmp/mwg.tgz; \
    npm cache clean --force; rm -rf /root/.npm /tmp/mwg.tgz; \
    node /opt/upa/docker/mwg-skill.mjs /usr/local/lib/node_modules/modern-web-guidance /opt/upa/templates/skills; \
    [ "$(modern-web-guidance --version)" = "${MWG_VERSION}" ]; \
    modern-web-guidance search "light dismiss dialog" | grep -q '"id"'

# Firebase CLI (firebase-tools, MIT; Settings → Accounts → Firebase / Google Cloud link+code sign-in and local Hosting
# emulator dry-runs: server/publishfirebase.ts, docs/kriya-one/PUBLISHING.md). Installed as root into /usr/local so
# `/usr/local/bin/firebase` and its realpath are root-owned and not writable by `agent` (dev.6 P1: the server runs as
# `upa` with CAP_DAC_READ_SEARCH and refuses any firebase binary the assistant can write). Pinned by tarball sha512
# (`npm view firebase-tools@<version> dist.integrity | cut -d- -f2 | base64 -d | xxd -p -c 256`), installed with
# --ignore-scripts, and its bundled tar 7.x replaced with sha512-pinned tar 8.1.5 via docker/vscode/deps.mjs (SEC2).
# Keep FIREBASE_TOOLS_VERSION equal to server/publishfirebase.ts (test/publish-security.test.ts checks).
ARG FIREBASE_TOOLS_VERSION=15.38.1
ARG FIREBASE_TOOLS_SHA512=51d3f8c7f5df5529402687832b2dd17589c9105d44fd7a426f31f681f018a13edb706978261e4f2eac226d41665ff40b97c53e925b3f7a1e17b435c171cf92cd
RUN set -e; \
    curl -fsSL -o /tmp/firebase-tools.tgz "https://registry.npmjs.org/firebase-tools/-/firebase-tools-${FIREBASE_TOOLS_VERSION}.tgz"; \
    echo "${FIREBASE_TOOLS_SHA512}  /tmp/firebase-tools.tgz" | sha512sum -c --quiet -; \
    NPM_CONFIG_PREFIX=/usr/local npm install -g --no-audit --no-fund --ignore-scripts /tmp/firebase-tools.tgz; \
    npm cache clean --force; rm -rf /root/.npm /tmp/firebase-tools.tgz; \
    node /opt/upa/docker/vscode/deps.mjs patch /usr/local/lib/node_modules/firebase-tools; \
    node /opt/upa/docker/vscode/deps.mjs check /usr/local/lib/node_modules/firebase-tools; \
    chown -hR root:root /usr/local/bin/firebase /usr/local/lib/node_modules/firebase-tools; \
    chmod -R go-w /usr/local/lib/node_modules/firebase-tools; \
    [ "$(HOME=/tmp/fb-check FIREBASE_SKIP_UPDATE_CHECK=1 NO_COLOR=1 /usr/local/bin/firebase --version)" = "${FIREBASE_TOOLS_VERSION}" ]; \
    rm -rf /tmp/fb-check; \
    du -sh /usr/local/lib/node_modules/firebase-tools

# Code & files (server/onecodetools.ts, server/onefilesearch.ts): Graphviz, so the assistant draws diagrams with `dot`
# (Settings → Code & files → "Diagrams with Graphviz"), and pdftotext (poppler-utils), so file search indexes PDFs.
# Runtime apt isn't possible (the server isn't root after start). gortex is not here: it is downloaded, pinned and
# checksum-verified, only when the user turns it on.
RUN apt-get update && apt-get install -y --no-install-recommends graphviz poppler-utils \
    && rm -rf /var/lib/apt/lists/* && dot -V && pdftotext -v

# VS Code in the browser on the canvas (server/vscode.ts, docs/kriya-one/vscode.md): code-server (coder/code-server,
# MIT; VS Code's open-source build, MIT), the release pinned per platform and checked against its sha256 (the digest
# GitHub lists for the asset), into /opt/code-server. Started by the server on first open as the session user, on
# 127.0.0.1 only, reached only through the panel's canvas origin (tools/vscode/start.sh). Left out of the ~714 MB
# release: its own Node (this image's Node 24 runs it; same major version, so its native modules load), GitHub
# Copilot's chat extension and its agent runtime (extensions/copilot, node_modules/@github/copilot-sdk-linux-*: an
# AI service of its own that Kriya doesn't use), @vscode/copilot-api (GitHub's proprietary terms, not open source: only
# the Copilot agent host loads it) and the Mermaid preview: about 194 MB stay. Extensions come from Open
# VSX only, never Microsoft's marketplace (start.sh sets EXTENSIONS_GALLERY). Kriya's own extension, kriya-control
# (docker/vscode/kriya-control: code_open / code_diff / code_run / code_state), is built in. Licences: docs/LICENSES-IN-IMAGE.md.
# SEC2: npm packages the release bundles with a known High/Critical CVE (cross-spawn 7.0.6, undici, ws, tar) are replaced by
# fixed, sha512-pinned versions (docker/vscode/dep-pins.json; tar 8.1.5 since 0.4.16), and the build stops if an old copy
# is left (docker/vscode/deps.mjs; test/sec2-codeserver-deps.test.ts, test/image/tar-copies.image.ts).
ARG CODE_SERVER_VERSION=4.146.0
ARG CODE_SERVER_SHA256_AMD64=cf7e82ca5fe1df664d43a43d900c3c9710f8f3403a5e8d0e18f6a12d10d7401b
ARG CODE_SERVER_SHA256_ARM64=3df88f7f1feecce3583ab0109c5f6bf14f90ae3a44939b4257ccd9850ef37a6e
ARG TARGETARCH
RUN set -e; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in amd64) sha="$CODE_SERVER_SHA256_AMD64" ;; arm64) sha="$CODE_SERVER_SHA256_ARM64" ;; *) echo "no code-server for $arch"; exit 1 ;; esac; \
    curl -fsSL -o /tmp/code-server.tgz "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server-${CODE_SERVER_VERSION}-linux-${arch}.tar.gz"; \
    echo "${sha}  /tmp/code-server.tgz" | sha256sum -c --quiet -; \
    mkdir -p /opt/code-server; \
    tar -xzf /tmp/code-server.tgz -C /opt/code-server --strip-components=1 --no-same-owner; \
    rm -f /tmp/code-server.tgz; \
    cd /opt/code-server; \
    rm -rf lib/node bin lib/vscode/extensions/copilot lib/vscode/extensions/mermaid-markdown-features lib/vscode/node_modules/@github/copilot-sdk-linux-* lib/vscode/node_modules/@vscode/copilot-api; \
    cp -r /opt/upa/docker/vscode/kriya-control lib/vscode/extensions/kriya-control; \
    node /opt/upa/docker/vscode/deps.mjs patch /opt/code-server; \
    node /opt/upa/docker/vscode/deps.mjs check /opt/code-server; \
    [ "$(node -p 'require("/opt/code-server/package.json").version')" = "${CODE_SERVER_VERSION}" ]; \
    HOME=/tmp/code-server-check node /opt/code-server --version | grep -q "^${CODE_SERVER_VERSION} "; \
    rm -rf /tmp/code-server-check; \
    du -sh /opt/code-server

# The kriya-host binaries Kriya One serves at /host/bin/ (server/hosts/hostlink.ts; KRIYA_HOST_DIST).
COPY --from=hostbuild /out /opt/upa/host-dist

# SEC1 · the command jail: every command an engine runs goes through it (server/jail.ts). Root's, read-only: the
# program, its rules (docker/jail/policy.json) and the links the engines get as their shell (/opt/upa/jail/bin/bash,
# sh). agent's login shell is the jail's bash too, for engines that take the shell from the passwd entry (Codex);
# the server, tmux and the entrypoint keep SHELL=/bin/bash (ENV below), so the engines themselves are not jailed.
COPY --from=jailbuild /out/kriya-jail /opt/upa/jail/kriya-jail
RUN set -e; \
    install -d -o root -g root -m 755 /opt/upa/jail/bin; \
    install -o root -g root -m 644 /opt/upa/docker/jail/policy.json /opt/upa/jail/policy.json; \
    chown root:root /opt/upa/jail/kriya-jail; chmod 755 /opt/upa/jail/kriya-jail; \
    ln -sfn ../kriya-jail /opt/upa/jail/bin/bash; ln -sfn ../kriya-jail /opt/upa/jail/bin/sh; \
    grep -qx /opt/upa/jail/bin/bash /etc/shells || echo /opt/upa/jail/bin/bash >> /etc/shells; \
    usermod -s /opt/upa/jail/bin/bash agent; \
    /opt/upa/jail/kriya-jail status
# GH1 · Settings → Accounts → GitHub (jail/gitcred.go, docs/kriya-one/GITHUB.md): git asks Kriya's sign-in first for
# https://github.com (git-credential-kriya: the jail's parent checks it is git's https transport asking, then asks the
# server), then gh's helper as before (a GH_TOKEN the user passed to commands). /usr/local/bin/gh (before /usr/bin in
# PATH) gives gh's API commands the same sign-in; outside a session's command it is the real gh, untouched.
RUN set -e; \
    ln -sfn ../kriya-jail /opt/upa/jail/bin/git-credential-kriya; \
    ln -sfn /opt/upa/jail/kriya-jail /usr/local/bin/gh; \
    git config --system --unset-all credential.https://github.com.helper || true; \
    git config --system credential.https://github.com.helper ''; \
    git config --system --add credential.https://github.com.helper /opt/upa/jail/bin/git-credential-kriya; \
    git config --system --add credential.https://github.com.helper '!/usr/bin/gh auth git-credential'; \
    test -x /usr/lib/git-core/git-remote-http; \
    [ "$(git config --system --get-all credential.https://github.com.helper | sed -n 2p)" = /opt/upa/jail/bin/git-credential-kriya ]

# R23: the steps above ran npm and codex as root with HOME=/home/agent, leaving root-owned ~/.npm and ~/.codex in the
# image's home (npm then fails in a container started without a /home/agent volume). The home is agent's.
RUN find /home/agent -mindepth 1 \! -user agent -exec chown -h agent:agent {} + && \
    [ -z "$(find /home/agent \! -user agent -print -quit)" ]

LABEL org.opencontainers.image.title="Kriya One" \
      org.opencontainers.image.description="One Kriya assistant in one container: chat, canvas, tools, workers, automations, approvals; on Claude Code, Codex or Antigravity" \
      org.opencontainers.image.source="https://github.com/trueskillacademy/kriya-one" \
      org.opencontainers.image.version="${KRIYA_VERSION}" \
      org.opencontainers.image.revision="${KRIYA_REVISION}" \
      one.kriya.codex="${CODEX_VERSION}" \
      one.kriya.agy-on-first-use="${AGY_VERSION}" \
      one.kriya.mwg="${MWG_VERSION}" \
      one.kriya.firebase-tools="${FIREBASE_TOOLS_VERSION}" \
      one.kriya.code-server="${CODE_SERVER_VERSION}"
# The panel on 7800, its canvas origin on 7900 (publish them as 8810 and 8910: the panel finds the canvas at its own
# port + 100). /agent and /home/agent are the assistant's (~/Kriya/<name>/data and home), /shared is ~/Kriya/shared.
# The engines keep their sign-ins in /home/agent (~/.claude, ~/.codex, ~/.gemini), never in /agent/.one.
ENV KRIYA_MODE=one \
    KRIYA_ONE_CONTAINER=1 \
    KRIYA_ONE_URL=http://localhost:8810 \
    UPA_SECRETS_FILE=/agent/.one/secrets.json \
    UPA_COOKIE_NAME=kriya_one_auth \
    UPA_CANVAS_PORT=7900 \
    UPA_TOOLS=all \
    UPA_SHARED_DIR=/shared \
    UPA_FILE_ROOTS=/shared \
    UPA_ADD_DIRS=/shared \
    UPA_CODEX_BIN=/usr/local/bin/codex \
    UPA_FIREBASE_BIN=/usr/local/bin/firebase \
    AGY_CLI_DISABLE_AUTO_UPDATE=true \
    SHELL=/bin/bash
VOLUME ["/agent", "/home/agent", "/shared"]
