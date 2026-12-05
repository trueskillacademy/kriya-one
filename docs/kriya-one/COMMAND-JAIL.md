# The command jail (SEC1, Kriya One 0.4.12)

## The problem in one line

Inside the container the engine (claude, codex, agy…) and every command it runs are the same uid (`agent`), so Linux
permissions can't say "only Claude Code may read `~/.claude/.credentials.json`". SECRETS-MAP.md lists what that
exposes today.

## Chosen mechanism: `kriya-jail`, a small Go program applied as the engines' **shell**

```
engine (claude / codex / …)         NOT jailed: logs in, refreshes, writes its own tokens as today
  └─ $SHELL -c "<command>"          = /opt/upa/jail/bin/bash  (a link to kriya-jail)
       └─ kriya-jail (parent, unjailed, tiny): allow-list HTTP proxy on 127.0.0.1:<random>, waits, forwards signals
            └─ kriya-jail inner → Landlock + seccomp + no_new_privs → exec /bin/bash -c "<command>"
                 └─ npm install, scripts, … (inherit the jail; can't undo it)
```

**Hook point** (vendor-neutral first):

| engine | how its commands reach the jail | status |
|---|---|---|
| Claude Code | `SHELL` and `CLAUDE_CODE_SHELL` = `/opt/upa/jail/bin/bash` in the session env. Checked on the CLI binary (2.1.3xx): the Bash tool's shell is `CLAUDE_CODE_SHELL` (must be a bash/zsh path: ours ends in `/bash`); **hooks run through `/bin/sh`, not that shell** (tested: a SessionStart/UserPromptSubmit hook ran as `/bin/sh -c`), so Kriya's own hooks (upa-hook writes `$UPA_STATE`) stay unjailed. `CLAUDE_CODE_SHELL_PREFIX` was rejected: it also wraps hooks and MCP servers. | enforced |
| Codex, Antigravity, OpenCode, Pi, Qwen | the user's shell: `SHELL` in their env **and** `agent`'s login shell in `/etc/passwd` (Codex reads the passwd entry, not `$SHELL`). tmux and the server keep `SHELL=/bin/bash` (image ENV), so the engines themselves are not started through the jail. | best-effort (an engine that execs `/bin/bash` by absolute path bypasses it: said in Settings) |
| app backends the assistant made (a canvas item's `start.sh`, a user tool under `tools/`) | started through `kriya-jail run` (`apps.ts`): folders + env jailed (the env the server passes on purpose kept), network left open (they serve the panel and call their APIs) | enforced (folders) |
| Kriya's bundled tools' backends (VS Code/code-server, web-browser) and the tool MCP servers the engine starts | not jailed (they hold the browser profile, need UPA_TOKEN, or are the user's IDE) | out of scope; VS Code's terminal and `code_run` stay unjailed (residual) |

Why not Claude Code's own sandbox (`sandbox.enabled`, bubblewrap): it needs unprivileged user namespaces, which
Docker's default seccomp profile refuses inside the container, and it is one vendor's. Landlock needs no root, no
namespaces, works in Docker (checked: kernel 6.17, ABI 7, Docker 29 default profile), and is the same code family as
the HS1 guard (`host/sandbox_linux.go`), from which the Landlock/seccomp/proxy code is adapted.

## Rules (folders, not file names) — `docker/jail/policy.json`, root-owned in the image

Landlock only *allows*; the jail starts from "nothing" and allows:

* **read-only**: `/` — carved around every hidden folder (a folder that holds a hidden one is allowed child by child,
  as HS1 does), so `/usr`, `/opt`, `/etc`, `$HOME/.bashrc`, `$UPA_HOME/master/CLAUDE.md`, `memory/`, `skills/`,
  `skills-plugin/`, engine binaries… are readable, not writable.
* **hidden** (no access, not listable): `~/.claude`, `~/.claude.json`, `~/.codex`, `~/.gemini`, `~/.antigravity`,
  `~/.config/opencode`, `~/.local/share/opencode`, `~/.pi`, `~/.qwen`, `~/.ssh`, `~/.gnupg`, `~/.config/gh`,
  `~/.docker`, `~/.git-credentials`, `~/.netrc`, `~/.npmrc`, `~/.config/code-server`, `~/.kube`, `~/.config/gcloud`,
  `~/.password-store`, `~/.kriya-host`, `$UPA_HOME/.one`, `$UPA_HOME/state` (approvals, session tokens, hooks
  settings, chat), `$UPA_HOME/tool-data` (browser profile), `$UPA_HOME/master/memory`, `$UPA_HOME/.provision`,
  `/run`, `/root`, and `/vault-key` (it sits under `/`, which is never granted whole: see below).
* **engine scratch** (`engineScratch`): `~/.claude/shell-snapshots` read-write although `~/.claude` is hidden (Claude
  Code's Bash shell writes and sources its snapshot there; a file can't be moved from there into `~/.claude`). A
  user tool's own `tool-data/<slug>` the same way (`KRIYA_JAIL_OWN`, set by the server only).
* **read-write**: the session's work folders (`KRIYA_JAIL_RW`, set by the server per session: a worker gets its own
  job folder; the master gets `workspaces`, `canvas`, `tools`, `uploads`, `public`, `master/drafts`), `/shared`,
  `/tmp`, `/var/tmp`, `/dev/shm`, package caches `~/.npm`, `~/.cache`.
* `/dev` (read + write to devices like /dev/null, ioctl), `/proc` (read; Landlock's ptrace rule already stops a jailed
  process from reading the engine's `/proc/<pid>/environ|mem`), `/sys` read.

A hidden folder inside a read-write root stays hidden (carving applies to rw roots too).

**Env**: names that look secret (`TOKEN|SECRET|PASSW|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH|COOKIE|_KEY$` and the
explicit list `UPA_TOKEN`, `KRIYA_ENGINE_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `UPA_SERVICE_*`) are cleared;
`KRIYA_JAIL_PASS_ENV` (a name list the server sets from Settings) keeps chosen ones.

**seccomp** (cheap, reused from HS1): ptrace, process_vm_*, keyctl, mount family, bpf, perf, kexec, modules,
userfaultfd, io_uring, open_by_handle_at, TIOCSTI/TIOCLINUX refused; **new AF_UNIX sockets always** (Landlock can't
hide a path socket, and tmux's server socket in /tmp or code-server's IPC socket would run a command outside the
jail; `socketpair` stays); with the network limited also every inet socket but plain TCP.

**Network** (`policy.net.mode`: `allowlist` default, or `full`): the parent's proxy allows CONNECT/HTTP to the listed
hosts only (model APIs, Kriya, package registries, GitHub; no IP literals), and loopback ports whose listener is a
**jailed** process (its environment carries `KRIYA_JAILED=1`, found through /proc: a dev server a command started),
never the panel's ports, Chromium's debugging port or an engine's own server. Landlock (ABI 4+) lets the
jail connect by TCP to the proxy port only.

* Enforced: TCP connects (Landlock), UDP/raw/SCTP/MPTCP sockets (seccomp), new unix sockets (seccomp), host
  allow-list for anything that goes through the proxy.
* Not enforceable inside the container without root/iptables per uid: DNS is not needed (the proxy resolves), but
  a jailed process that already holds a socket passed from outside could use it (none are passed); Landlock can't
  filter by destination address, so the proxy is the only way out. Engines (unjailed) keep full network.
* Kernel without Landlock ABI 4 (< 6.7): network falls back to "full" with the warning.

**Canary**: `~/.aws/credentials` with fake keys, made by the entrypoint only where there is no `~/.aws` (a marker
file `~/.aws/.kriya-canary` says so; a user's real `~/.aws` stays hidden), agent-owned, readable by the jail on
purpose. The server watches it (`kriya-jail canary-watch`, inotify IN_OPEN/IN_ACCESS, run as `upa`) and
puts an alert in the master's inbox and the audit log on any open.

**Rules come from root**: `/opt/upa/jail/policy.json` (root 0644 in the image). Per session the server adds only
folders (`KRIYA_JAIL_RW`, `KRIYA_JAIL_OWN`), env names to keep (`KRIYA_JAIL_PASS_ENV`) and the network mode; a jailed
command that changes those and starts the jail again only narrows it (Landlock layers intersect), and
`KRIYA_JAILED=1` makes a nested start a plain exec.

**Degrade**: `kriya-jail status` (JSON: available, ABI, network, reason). No Landlock → commands run unjailed, the
server logs a WARNING once, the inbox gets one notice, and Settings shows a red "Command jail: unavailable" badge with the reason.
`KRIYA_JAIL=off` in the server env turns it off on purpose (same badge).

## What it does not do (said plainly)

* The engine processes are not jailed (by design): a prompt-injected engine can still use its own file tools.
  Extra layer added: Claude sessions get `permissions.deny` Read/Edit/Write rules for the hidden folders.
* `sudo upa-install apt …` can't run from a jailed command (no_new_privs blocks setuid): ask the user / run it from
  the panel's terminal (unjailed).
* User secrets saved in Settings → Secrets (e.g. `GH_TOKEN`) no longer reach commands (design: "GitHub/git
  credentials: Kriya server, on approval"); `KRIYA_JAIL_PASS_ENV=GH_TOKEN` in the container's env passes chosen ones.
* `npm install -g` into `~/.npm-global` is refused (it would let a command replace the engine binary); `npx` works.
* Project-level `.claude/settings.json` hooks in a work folder: Landlock can't protect a file that doesn't exist yet
  inside a writable folder, so Claude sessions run with `--setting-sources user` when the jail is on (project/local
  settings ignored; Kriya's settings come from `--settings`).
