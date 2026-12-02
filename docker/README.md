# The Kriya One image

`agent.Dockerfile` is the base (one assistant per container); `one.Dockerfile` builds Kriya One on it.
`build-one.sh` builds both for this machine's architecture.

| File | What |
|---|---|
| `agent.Dockerfile` | Ubuntu 24.04 + Node 24 + Chromium (Playwright) (no Claude Code: `WITH_CLAUDE_CODE=0`, the default; [ENGINE-CLIS.md](../docs/kriya-one/ENGINE-CLIS.md)) + ffmpeg, uv; the app in `/opt/upa`; users `agent` (uid 1000: the sessions) and `upa` (uid 990: the server) |
| `one.Dockerfile` | on the base: Codex, the Antigravity CLI, the Modern Web Guidance skill, Graphviz, poppler-utils, the kriya-host binaries; `KRIYA_MODE=one` |
| `build-one.sh` | builds both: `kriya-agent:one-base`, then `kriya-one:local` and `kriya-one:<git sha>` |
| `entrypoint` | as root: lock `/agent/state/.agent.lock`, folders (no secret is exported), `/run` for `upa` only, `upa-firewall`, `UPA_COMPAT_LINKS`, replay provisioning, `seed-claude.mjs`; then the server as `upa` (CAP_DAC_READ_SEARCH only) |
| `upa-firewall` | host-port allowlist (`UPA_HOST_PORTS`; `UPA_ALLOW_LAN`; `UPA_HOST_IPS`) and service destinations elsewhere (`UPA_ALLOW_DESTS`, host:port from Settings → Services) |
| `upa-install` | `apt <pkg…>` and `list` are what the agent may `sudo`; `script <name> < file.sh` and `remove-script <name>` are for the owner (`docker exec -u root kriya-<id> upa-install …`) |
| `seed-claude.mjs` | marks onboarding done and `/agent/master` trusted in `~/.claude.json` |
| `verify/verify-session-uid.sh <id>` | live check of a running agent: server as `upa`, sessions as `agent`, no way for `agent` to the secrets |
| `verify/smoke-image.sh [image] [platform] [port]` | Docker-only smoke test of any image and arch (also under QEMU): health, Claude, binaries, headless Chromium, every tool's MCP server (`verify/mcp-list.mjs`), a render |


Notes:

- **NET_ADMIN is dropped from the bounding set** of everything the entrypoint starts (the server, tmux, Claude,
  `sudo upa-install`, provisioning scripts), so even root via `sudo upa-install script` can't change the firewall Root scripts (the owner's, see `upa-install`) can still change files in the container's writable layer, which a
  plain `docker restart` keeps; recreate the container (`kriya-one update`, or `docker rm` + `docker run`) to start
  from the image again.
- **`/agent/.provision` is root's** (0755, files 0644), so the agent can't plant packages or scripts that run as root
  on the next start; the entrypoint skips anything else. On the host that folder can't be removed by the user
  directly: use `docker exec -u root kriya-<id> upa-install remove-script <name>`, or a throwaway container.
- **Two users.** The server runs as `upa`; the tmux server, every Claude session, the tools' MCP servers and the
  app backends run as `agent` (the host user's uid, so files in `/shared` and mounts stay theirs). The server starts
  them with `sudo --preserve-env -u agent env …` (sudoers: `upa` may run `/usr/bin/env` as `agent`, nothing else, with
  `SETENV`), which drops its capability. Their environment (user and tool secrets, session tokens) goes through
  sudo's environment, and a session's through a 0640 file its shell reads and removes, never a command line, which
  `ps` shows to every process in the container (`test/cmdline-secrets.test.ts`). `/run` is `upa`'s and 0700, so `agent` can't reach `/run/upa/secrets.json` (0600, owned by the host
  user) at all; the server reads it with `CAP_DAC_READ_SEARCH`, its only capability (the installer adds it). The
  same holds for `/run/upa/services.json` (service tokens; a tool that declares a service gets only that service's
  token, in its own environment). The capability also lets the server read the sessions' 0600 transcripts. Different uids also close `/proc/<server>/environ` and `mem`.
  Both users share the group `agent` and umask 002 for `/agent`; the entrypoint opens up older agent folders once.
  `agent` may `sudo` only `upa-install apt|list` (root could read the secrets). Without `DAC_READ_SEARCH` the
  entrypoint falls back to running the server as `agent` and logs a warning.
- Platform secrets (`UPA_PASSWORD` and the others in `server/safeenv.ts`) are read by the server
  from `UPA_SECRETS_FILE` (env wins, for tests and dev); the entrypoint exports nothing. The tmux server, the Claude
  sessions, their tools and app backends get a scrubbed environment (`server/safeenv.ts`), so none of them sees a
  platform secret or a Claude credential. The user's own secrets (e.g. `GH_TOKEN`) reach the sessions explicitly; tool
  secrets are `state/secrets.env` merged with `UPA_SECRETS_FILE` (the file wins), each tool getting the ones its
  manifest declares.
- Claude signs in inside the container with Claude Code's own `/login`; the login stays in `/home/agent/.claude`
  (the agent's bind-mounted home) and workers reuse it. Kriya never handles a Claude token.
