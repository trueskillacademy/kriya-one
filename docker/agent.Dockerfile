# The base of the Kriya One image (docker/one.Dockerfile builds on it; docker/build-one.sh builds both): one assistant
# per container (the agent server, tmux, the master and worker Claude Code sessions). Data is bind-mounted: /agent
# (UPA_HOME), /home/agent (~/.claude …).
#   docker build -f docker/agent.Dockerfile -t kriya-agent:one-base .
ARG UV_VERSION=0.12.15
FROM node:24-bookworm-slim AS node
FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv

FROM node:24-bookworm-slim AS deps
WORKDIR /opt/upa
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM ubuntu:24.04
ARG AGENT_UID=1000
ARG AGENT_GID=1000
# = CLAUDE_CODE_VERSION in server/claudecode.ts (the one place it is set; scripts/build-arch.sh and the amd64 builder pass it).
ARG CLAUDE_CODE_VERSION=2.1.322
# Claude Code is proprietary (Anthropic's terms), so it is not in the image: Kriya One installs it on first use into the
# home volume (server/engineinstall.ts), and docker/one.Dockerfile refuses a base that has it. WITH_CLAUDE_CODE=1 builds
# it in for an image of your own that you don't redistribute.
ARG WITH_CLAUDE_CODE=0
# Same as playwright-core in package-lock.json, so the browser revision matches what the tools expect.
ARG PLAYWRIGHT_VERSION=1.64.1

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    DISABLE_AUTOUPDATER=1 \
    DISABLE_TELEMETRY=1 \
    DISABLE_ERROR_REPORTING=1 \
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1

# The web-browser tool's engine (tools/web-browser/lib/engine.mjs): libegl1 (glvnd's libEGL.so.1) lets Chromium's ANGLE
# reach the NVIDIA driver the container gets with the GPU (the driver's own libraries and Vulkan ICD come with it, from
# the NVIDIA Container Toolkit); xvfb is the virtual display for its non-headless mode; pulseaudio is its audio output
# and the live view's sound (lib/audio.mjs). Without a GPU nothing changes: Chromium renders in software.
RUN apt-get update && apt-get install -y --no-install-recommends \
      tmux jq git gh curl wget ca-certificates ffmpeg zip unzip xz-utils python3 python3-venv python3-pip build-essential \
      tini sudo iptables procps less tzdata util-linux qpdf \
      fontconfig fonts-noto-core fonts-noto-color-emoji fonts-inter fonts-roboto fonts-dejavu-core \
      libegl1 libgles2 libvulkan1 xvfb xauth pulseaudio pulseaudio-utils \
    && rm -rf /var/lib/apt/lists/*

# GitHub: with a GH_TOKEN secret (Kriya One settings → Secrets), gh works and git push over https uses the same token.
RUN git config --system credential.https://github.com.helper '' \
    && git config --system --add credential.https://github.com.helper '!gh auth git-credential'

# Node 24 + npm from the official image; Playwright; Claude Code pinned (CLAUDE_CODE_VERSION) with WITH_CLAUDE_CODE=1.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && npm install -g playwright@${PLAYWRIGHT_VERSION} \
 && if [ "$WITH_CLAUDE_CODE" = 1 ]; then npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}; fi \
 && npm cache clean --force

# OpenAI's Codex CLI for workers with harness codex (docs/HARNESSES.md): not in the default image (it adds ~410 MB on
# arm64, ~455 MB on amd64); installed on first use into /home/agent/.npm-global instead. WITH_CODEX=1 builds it in.
# Pinned like Claude Code; keep CODEX_VERSION equal to server/codexproto.ts CODEX_VERSION.
ARG WITH_CODEX=0
ARG CODEX_VERSION=0.166.0
RUN if [ "$WITH_CODEX" = 1 ]; then npm install -g @openai/codex@${CODEX_VERSION} && npm cache clean --force && codex --version; fi

# Google's Antigravity CLI (agy) for sessions with harness agy (docs/HARNESSES.md): not in the default image (one
# binary of ~258 MB on arm64, ~275 MB on amd64); installed on first use into /home/agent/.local/bin instead.
# WITH_AGY=1 builds it in, from the official installer's own download, checked against its sha512. Keep AGY_VERSION,
# AGY_BUILD and the checksums equal to server/agyproto.ts (test/agyproto.test.ts checks).
ARG WITH_AGY=0
ARG AGY_VERSION=1.5.16
ARG AGY_BUILD=1.5.16-5250855658717184
RUN if [ "$WITH_AGY" = 1 ]; then \
      case "$(uname -m)" in \
        x86_64) u=linux-x64/cli_linux_x64.tar.gz; s=3dee9f26e298156db673f6ce2a0f5dfed5b30006e04ceb9809c68070e7b717587b33a3da0f8bc2eda45af81a50bc8b14c82b28ae5832bcfe3e7fd49397117b31 ;; \
        aarch64) u=linux-arm/cli_linux_arm64.tar.gz; s=23c193151499a4986fd5fa0d8132665cc8ffbad6cc0b3ff4fd53a2cb68abb76b149a992b836d53063443cd89add335f14d8134fb02abdcecbf6e1eaef6c53d33 ;; \
        *) echo "no Antigravity CLI build for $(uname -m)"; exit 1 ;; \
      esac \
      && curl -fsSL -o /tmp/agy.tgz "https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_BUILD}/$u" \
      && echo "$s  /tmp/agy.tgz" | sha512sum -c --quiet - \
      && tar -xzf /tmp/agy.tgz -C /usr/local/bin antigravity && mv /usr/local/bin/antigravity /usr/local/bin/agy \
      && rm /tmp/agy.tgz && agy --version; \
    fi

# Chromium for the tools that drive or render pages (web-browser, file-downloader): $CHROMIUM_PATH. The same install
# brings Playwright's headless shell (no process-singleton socket, so it runs in the command jail): the web-devtools
# test browser's, /usr/local/bin/chromium-headless-shell. Playwright's folder
# is chrome-linux-arm64 on arm64 and chrome-linux64 on amd64; code must use CHROMIUM_PATH, not the folder name.
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=0 npx playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium \
 && chrome="$(find /opt/ms-playwright -path '*/chromium-*/chrome-linux*/chrome' -type f | head -1)" \
 && test -x "$chrome" && ln -s "$chrome" /usr/local/bin/chromium \
 && shell="$(find /opt/ms-playwright -path '*/chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell' -type f | head -1)" \
 && test -x "$shell" && ln -s "$shell" /usr/local/bin/chromium-headless-shell \
 && chmod -R a+rX /opt/ms-playwright && rm -rf /var/lib/apt/lists/*
ENV CHROMIUM_PATH=/usr/local/bin/chromium

# uv from its own multi-arch image (static binaries; pip from inside a buildx builder can stall on PyPI).
COPY --from=uv /uv /uvx /usr/local/bin/

# Multi-arch (scripts/build-arch.sh, scripts/amd64-builder/): every binary above is per platform (apt, node, Claude Code's native package
# chosen by npm optionalDependencies, Playwright's Chromium, uv's image). Fail the build if one is the wrong arch.
# Malloc=1: Claude Code's Bun runtime aborts ("MemoryExhaustion") under QEMU without it; harmless natively.
ARG TARGETARCH
RUN set -e; arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    want=$(case "$arch" in amd64) echo 62;; arm64) echo 183;; esac); \
    cc=; [ "$WITH_CLAUDE_CODE" != 1 ] || cc="$(readlink -f "$(command -v claude)")"; \
    for b in /usr/local/bin/node /usr/local/bin/uv "$(readlink -f /usr/local/bin/chromium)" $cc; do \
      m=$(od -An -t u2 -j 18 -N 2 "$b" | tr -d ' '); \
      [ "$m" = "$want" ] || { echo "$b: ELF machine $m, want $want ($arch)"; exit 1; }; done; \
    if [ "$WITH_CLAUDE_CODE" = 1 ]; then Malloc=1 claude --version; else ! command -v claude; fi; \
    node --version && chromium --version && uv --version

# Two users. `agent` matches the host user, so the bind-mounted folders stay theirs: the Claude sessions, tools and app
# backends run as it. `upa` (SERVER_UID, primary group agent) runs the server, which alone may read /run/upa
# (secrets.json): /run is upa's, mode 0700. The server starts sessions as `agent` through sudo, passing exactly the
# environment it chose through sudo's own (--preserve-env, so SETENV; never on a command line: server/safeenv.ts). `agent` may sudo only `upa-install apt|list` (no root shell: root
# could read the secrets).
ARG SERVER_UID=990
# `kriya-browser` (BROWSER_UID, primary group agent) runs the web browser's Chromium (SEC1 part 3,
# tools/web-browser/lib/browserd.mjs): its profile (cookies, logins) is kriya-browser's 0700 and Chromium has no
# debugging port, only a pipe held by the broker. `agent` may start exactly that broker as it (no environment, no
# shell); docker/browser-user moves a 0.4.11 profile over on start.
ARG BROWSER_UID=991
# `kriya-devtools` (DEVTOOLS_UID, a group of its own: NOT in group agent) runs the web-devtools test browser (DT1,
# tools/web-devtools: Google's chrome-devtools-mcp and a throwaway Chromium) in the jail with its own policy, so it
# reads none of the agent's files, the vault or the web browser's profile; docker/upa-firewall lets it reach loopback
# only. `agent` may start exactly bin/kriya-devtoolsd as it (sudo resets the environment; the script sets the rest).
ARG DEVTOOLS_UID=992
RUN (userdel -r ubuntu 2>/dev/null || true) \
 && groupadd -g ${AGENT_GID} agent \
 && useradd -m -u ${AGENT_UID} -g ${AGENT_GID} -s /bin/bash agent \
 && useradd -r -M -d /home/agent -u ${SERVER_UID} -g ${AGENT_GID} -s /usr/sbin/nologin upa \
 && useradd -r -M -d /var/lib/kriya-browser -u ${BROWSER_UID} -g ${AGENT_GID} -s /usr/sbin/nologin kriya-browser \
 && useradd -r -M -d /var/lib/kriya-devtools -u ${DEVTOOLS_UID} -U -s /usr/sbin/nologin kriya-devtools \
 && printf '%s\n' \
      'agent ALL=(root) NOPASSWD: /opt/upa/docker/upa-install apt *, /usr/local/bin/upa-install apt *, /opt/upa/docker/upa-install list, /usr/local/bin/upa-install list' \
      > /etc/sudoers.d/upa-install \
 && printf '%s\n' \
      'Defaults:upa !use_pty, !lecture, !pam_session, !syslog, umask=0002, umask_override' \
      'upa ALL=(agent) NOPASSWD:SETENV: /usr/bin/env' \
      > /etc/sudoers.d/upa-server \
 && printf '%s\n' \
      'Defaults>kriya-browser !use_pty, !lecture, !pam_session, !syslog, env_reset' \
      'agent ALL=(kriya-browser) NOPASSWD: /opt/upa/tools/web-browser/bin/kriya-browserd' \
      > /etc/sudoers.d/kriya-browser \
 && printf '%s\n' \
      'Defaults>kriya-devtools !use_pty, !lecture, !pam_session, !syslog, env_reset' \
      'agent ALL=(kriya-devtools) NOPASSWD: /opt/upa/tools/web-devtools/bin/kriya-devtoolsd' \
      > /etc/sudoers.d/kriya-devtools \
 && chmod 440 /etc/sudoers.d/upa-install /etc/sudoers.d/upa-server /etc/sudoers.d/kriya-browser /etc/sudoers.d/kriya-devtools \
 && visudo -c \
 && install -d -o upa -g root -m 0700 /run/upa \
 && install -d -o kriya-browser -g ${AGENT_GID} -m 0750 /var/lib/kriya-browser \
 && install -d -o kriya-devtools -g kriya-devtools -m 0711 /var/lib/kriya-devtools \
 && chown upa:root /run && chmod 0700 /run

COPY --from=deps /opt/upa/node_modules /opt/upa/node_modules
COPY . /opt/upa
RUN chmod 755 /opt/upa/docker/entrypoint /opt/upa/docker/upa-firewall /opt/upa/docker/upa-install /opt/upa/docker/browser-user /opt/upa/tools/web-browser/bin/kriya-browserd /opt/upa/tools/web-devtools/bin/kriya-devtoolsd /opt/upa/bin/* \
 && ln -s /opt/upa/docker/upa-install /usr/local/bin/upa-install \
 && ln -s /opt/upa/bin/upa /usr/local/bin/upa \
 && install -m 0644 /opt/upa/docker/kriya-session-path.sh /etc/profile.d/kriya-session-path.sh
# The image's npm bundles tar 7.5.22: replaced by the sha512-pinned 7.5.24 (npm's own pin: npm needs tar 7's API, so the
# tar 8 fixes wait for an npm that ships it), and the build stops if an old copy is left (docker/vscode/deps.mjs,
# dep-pins.json; the same as code-server's in docker/one.Dockerfile, where tar is 8.1.5).
RUN node /opt/upa/docker/vscode/deps.mjs patch /usr/local/lib/node_modules/npm \
 && node /opt/upa/docker/vscode/deps.mjs check /usr/local/lib/node_modules/npm \
 && npm --version

# The release (VERSION, scripts/release.mjs): declared this late so a new version doesn't rebuild the layers above.
ARG UPA_VERSION=""
ARG KRIYA_VERSION=dev
ARG KRIYA_REVISION=unknown
LABEL org.opencontainers.image.title="Kriya agent" \
      org.opencontainers.image.version="${KRIYA_VERSION}" \
      org.opencontainers.image.revision="${KRIYA_REVISION}"

# Agent-installed npm/pip/uv tools live in /home/agent (a bind mount), so they survive a recreate.
# SEC-PATH (0.4.17): PATH is root's folders only: it is what the entrypoint (root), the health check (root), a `docker
# exec` and the server (upa) look programs up in, and the agent writes ~/.local/bin. The sessions get UPA_SESSION_PATH
# (the agent's own folders first) from the server (server/safeenv.ts asSessionUser); an agent login shell from
# /etc/profile.d/kriya-session-path.sh.
ENV HOME=/home/agent \
    SHELL=/bin/bash \
    NPM_CONFIG_PREFIX=/home/agent/.npm-global \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    UPA_SESSION_PATH=/home/agent/.local/bin:/home/agent/.npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    UPA_HOME=/agent \
    UPA_HOST=0.0.0.0 \
    UPA_PORT=7800 \
    UPA_NODE_MODULES=/opt/upa/node_modules \
    UPA_TOOL_ENV=PLAYWRIGHT_BROWSERS_PATH,CHROMIUM_PATH,UPA_NODE_MODULES,TZ \
    UPA_SECRETS_FILE=/run/upa/secrets.json \
    UPA_VERSION=${UPA_VERSION}

WORKDIR /agent
# 7900: the canvas origin (canvas pages and tool apps on their own origin, server/canvasorigin.ts).
EXPOSE 7800 7900
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=6 CMD /usr/bin/curl -fsS http://127.0.0.1:7800/healthz || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/upa/docker/entrypoint"]
