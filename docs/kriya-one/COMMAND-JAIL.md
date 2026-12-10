# The command jail (SEC1, Kriya One 0.4.12)

## The problem in one line

Inside the container the engine (claude, codex, agy…) and every command it runs are the same uid (`agent`), so Linux
permissions can't say "only Claude Code may read `~/.claude/.credentials.json`". SECRETS-MAP.md lists what that
exposes today.

## Chosen mechanism: `kriya-jail`, a small Go program applied as the engines' **shell**

```
engine (claude / codex / …)         NOT jailed: logs in, refreshes, writes its own tokens as today
  └─ $SHELL -c "<command>"          = /opt/upa/jail/bin/bash  (a link to kriya-jail)
       └─ kriya-jail (parent, unjailed, tiny): HTTP proxy (any website) on 127.0.0.1:<random>, waits, forwards signals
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
* **hidden** (no access, not listable): `~/.claude` (0.4.17: as a whole only without a grant; see "0.4.17: ~/.claude narrowed" below), `~/.claude.json`, `~/.codex`, `~/.gemini`, `~/.antigravity`,
  `~/.config/opencode`, `~/.local/share/opencode`, `~/.pi`, `~/.qwen`, `~/.ssh`, `~/.gnupg`, `~/.config/gh`,
  `~/.docker`, `~/.git-credentials`, `~/.netrc`, `~/.npmrc`, `~/.config/code-server`, `~/.kube`, `~/.config/gcloud`,
  `~/.password-store`, `~/.kriya-host`, `$UPA_HOME/.one`, `$UPA_HOME/state` (approvals, session tokens, hooks
  settings, chat), `$UPA_HOME/tool-data` (browser profile), `$UPA_HOME/master/memory`, `$UPA_HOME/.provision`,
  `/run`, `/root`, `/vault-key` (it sits under `/`, which is never granted whole: see below), and the browser's
  broker socket folder `/var/lib/kriya-browser` (0412-browser; where Chromium runs as agent its socket is in
  `tool-data/web-browser/browserd`, hidden with `tool-data`). New AF_UNIX sockets are refused by seccomp as well.
* **engine scratch** (`engineScratch`): `~/.claude/shell-snapshots` read-write although `~/.claude` is hidden (Claude
  Code's Bash shell writes and sources its snapshot there; a file can't be moved from there into `~/.claude`). A
  user tool's own `tool-data/<slug>` the same way (`KRIYA_JAIL_OWN`, set by the server only).
* **read-write**: the session's work folders (`KRIYA_JAIL_RW`, set by the server per session: a worker gets its own
  job folder; the master gets `workspaces`, `canvas`, `tools`, `uploads`, `public`, `master/drafts`), `/shared`,
  `/tmp`, `/var/tmp`, `/dev/shm`, package caches `~/.npm`, `~/.cache`.
* `/dev` (read + write to devices like /dev/null, ioctl), `/proc` (read; Landlock's ptrace rule already stops a jailed
  process from reading the engine's `/proc/<pid>/environ|mem`), `/sys` read.

A hidden folder inside a read-write root stays hidden (carving applies to rw roots too).

**Env**: names that look secret (`TOKEN|SECRET|PASSW|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH|COOKIE|_KEY$`, prefixes
`UPA_SERVICE_`, `AWS_`, `AZURE_`, `LP_`) are cleared, and the policy's explicit list (platform secrets: `UPA_TOKEN`,
`KRIYA_ENGINE_KEY`, Claude/Anthropic/OpenAI/Gemini keys…) always. `KRIYA_JAIL_PASS_ENV` keeps chosen names (never
one on the explicit list): the server sets it per session from the admin's `KRIYA_JAIL_PASS_ENV` on the container
plus the secrets the user ticked **Commands may use this** for in Settings → Secrets (`server/secretpass.ts`,
`.one/secrets-commands.json`, upa 0600; off by default, a panel-only route, no agent verb).

**seccomp** (cheap, reused from HS1): ptrace, process_vm_*, keyctl, mount family, bpf, perf, kexec, modules,
userfaultfd, io_uring, open_by_handle_at, TIOCSTI/TIOCLINUX refused; **new AF_UNIX sockets always** (Landlock can't
hide a path socket, and tmux's server socket in /tmp or code-server's IPC socket would run a command outside the
jail; `socketpair` stays); with the network limited also every inet socket but plain TCP.

**Network** (`policy.net.mode`: `proxy` default, or `full`; the old name `allowlist` means `proxy`). **Since 0.4.17
(NETOPEN, 9 Dec 2026) commands can reach any website**: the parent's proxy forwards CONNECT/HTTP to any host and port
(`curl`, `git`, `npm`, `pip`, APIs, downloads, SSH-over-HTTPS and other ports through CONNECT) and logs every
connection (`connect` / `denied` events in `state/logs/jail.jsonl`; logging only, nothing is blocked by it). Still
refused (they protect Kriya, not the user's browsing): the cloud metadata services (169.254.169.254, 100.100.100.200,
168.63.129.16, `fd00:ec2::254`, `metadata.google.internal`, …) and all other link-local, unspecified and multicast
addresses, including decimal/hex/octal spellings and names that resolve to them; Kriya's own ports (`denyLocalPorts`,
the panel and canvas ports) on this machine and on a private or docker-bridge address; and loopback ports whose
listener is not a **jailed** process of the same session (JAIL4, below; its environment carries `KRIYA_JAILED=1`,
found through /proc), never Chromium's debugging port or an engine's own server. Landlock (ABI 4+) lets the jail
connect by TCP to the proxy port only. A program that ignores `HTTP(S)_PROXY` and opens its own socket cannot reach
anything (Landlock) and must be told to use the proxy.

**JAIL4 (0.4.15): a session's own loopback servers.** The jailed listener must also be of the **same session**
(`UPA_SESSION` in its environment, read from /proc as the `kriya-jail stop` broker reads it; the proxy's session is its
unjailed parent's, which the command can't change): one worker's command can't open another worker's test server
(403: "not a server this session's commands started … start yours on $PORT"). A jailed listener of **no** session (an
app backend's `kriya-jail run`) keeps the rule before. The server gives each session its own 20 ports
(`server/sessionports.ts`: `$PORT` = `$KRIYA_PORT_BASE`, 20000–29999, kept in `state/session-ports.json`) and workers are
told to start test servers there. Not covered: a process the engine starts outside the jail (an MCP server, the test
browser) is not limited by it, and a command can choose to clear `UPA_SESSION` for its own server (making it reachable
like an app backend's): that only exposes its own server, never another's.

* Enforced: TCP connects (Landlock), UDP/raw/SCTP/MPTCP sockets (seccomp), new unix sockets (seccomp), the refused
  addresses above for anything that goes through the proxy.
* Not enforceable inside the container without root/iptables per uid: DNS is not needed (the proxy resolves), but
  a jailed process that already holds a socket passed from outside could use it (none are passed); Landlock can't
  filter by destination address, so the proxy is the only way out. Engines (unjailed) keep full network.
* Kernel without Landlock ABI 4 (< 6.7): network falls back to "full" with the warning.

**Removed in 0.4.17 (JAIL-NET, 0.4.14):** the services-and-extra-hosts list. Settings → Security & logins → Command
jail → "Extra hosts commands may reach" (`security.jail.extraHosts`), `state/jail-net.json`, `KRIYA_JAIL_NET_FILE` and
`KRIYA_JAIL_HOSTS` no longer do anything (the installers still accept `KRIYA_JAIL_HOSTS`, ignored; an old
`state/jail-net.json` is never read). The card says "Commands can reach any website."

## Chosen mechanism: `kriya-jail`, a small Go program applied as the engines' **shell**

```
engine (claude / codex / …)         NOT jailed: logs in, refreshes, writes its own tokens as today
  └─ $SHELL -c "<command>"          = /opt/upa/jail/bin/bash  (a link to kriya-jail)
       └─ kriya-jail (parent, unjailed, tiny): HTTP proxy (any website) on 127.0.0.1:<random>, waits, forwards signals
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
* **hidden** (no access, not listable): `~/.claude` (0.4.17: as a whole only without a grant; see "0.4.17: ~/.claude narrowed" below), `~/.claude.json`, `~/.codex`, `~/.gemini`, `~/.antigravity`,
  `~/.config/opencode`, `~/.local/share/opencode`, `~/.pi`, `~/.qwen`, `~/.ssh`, `~/.gnupg`, `~/.config/gh`,
  `~/.docker`, `~/.git-credentials`, `~/.netrc`, `~/.npmrc`, `~/.config/code-server`, `~/.kube`, `~/.config/gcloud`,
  `~/.password-store`, `~/.kriya-host`, `$UPA_HOME/.one`, `$UPA_HOME/state` (approvals, session tokens, hooks
  settings, chat), `$UPA_HOME/tool-data` (browser profile), `$UPA_HOME/master/memory`, `$UPA_HOME/.provision`,
  `/run`, `/root`, `/vault-key` (it sits under `/`, which is never granted whole: see below), and the browser's
  broker socket folder `/var/lib/kriya-browser` (0412-browser; where Chromium runs as agent its socket is in
  `tool-data/web-browser/browserd`, hidden with `tool-data`). New AF_UNIX sockets are refused by seccomp as well.
* **engine scratch** (`engineScratch`): `~/.claude/shell-snapshots` read-write although `~/.claude` is hidden (Claude
  Code's Bash shell writes and sources its snapshot there; a file can't be moved from there into `~/.claude`). A
  user tool's own `tool-data/<slug>` the same way (`KRIYA_JAIL_OWN`, set by the server only).
* **read-write**: the session's work folders (`KRIYA_JAIL_RW`, set by the server per session: a worker gets its own
  job folder; the master gets `workspaces`, `canvas`, `tools`, `uploads`, `public`, `master/drafts`), `/shared`,
  `/tmp`, `/var/tmp`, `/dev/shm`, package caches `~/.npm`, `~/.cache`.
* `/dev` (read + write to devices like /dev/null, ioctl), `/proc` (read; Landlock's ptrace rule already stops a jailed
  process from reading the engine's `/proc/<pid>/environ|mem`), `/sys` read.

A hidden folder inside a read-write root stays hidden (carving applies to rw roots too).

**Env**: names that look secret (`TOKEN|SECRET|PASSW|API_?KEY|PRIVATE_?KEY|CREDENTIAL|AUTH|COOKIE|_KEY$`, prefixes
`UPA_SERVICE_`, `AWS_`, `AZURE_`, `LP_`) are cleared, and the policy's explicit list (platform secrets: `UPA_TOKEN`,
`KRIYA_ENGINE_KEY`, Claude/Anthropic/OpenAI/Gemini keys…) always. `KRIYA_JAIL_PASS_ENV` keeps chosen names (never
one on the explicit list): the server sets it per session from the admin's `KRIYA_JAIL_PASS_ENV` on the container
plus the secrets the user ticked **Commands may use this** for in Settings → Secrets (`server/secretpass.ts`,
`.one/secrets-commands.json`, upa 0600; off by default, a panel-only route, no agent verb).

**seccomp** (cheap, reused from HS1): ptrace, process_vm_*, keyctl, mount family, bpf, perf, kexec, modules,
userfaultfd, io_uring, open_by_handle_at, TIOCSTI/TIOCLINUX refused; **new AF_UNIX sockets always** (Landlock can't
hide a path socket, and tmux's server socket in /tmp or code-server's IPC socket would run a command outside the
jail; `socketpair` stays); with the network limited also every inet socket but plain TCP.

**Network** (`policy.net.mode`: `proxy` default, or `full`; the old name `allowlist` means `proxy`). **Since 0.4.17
(NETOPEN, 9 Dec 2026) commands can reach any website**: the parent's proxy forwards CONNECT/HTTP to any host and port
(`curl`, `git`, `npm`, `pip`, APIs, downloads, SSH-over-HTTPS and other ports through CONNECT) and logs every
connection (`connect` / `denied` events in `state/logs/jail.jsonl`; logging only, nothing is blocked by it). Still
refused (they protect Kriya, not the user's browsing): the cloud metadata services (169.254.169.254, 100.100.100.200,
168.63.129.16, `fd00:ec2::254`, `metadata.google.internal`, …) and all other link-local, unspecified and multicast
addresses, including decimal/hex/octal spellings and names that resolve to them; Kriya's own ports (`denyLocalPorts`,
the panel and canvas ports) on this machine and on a private or docker-bridge address; and loopback ports whose
listener is not a **jailed** process of the same session (JAIL4, below; its environment carries `KRIYA_JAILED=1`,
found through /proc), never Chromium's debugging port or an engine's own server. Landlock (ABI 4+) lets the jail
connect by TCP to the proxy port only. A program that ignores `HTTP(S)_PROXY` and opens its own socket cannot reach
anything (Landlock) and must be told to use the proxy.

**JAIL4 (0.4.15): a session's own loopback servers.** The jailed listener must also be of the **same session**
(`UPA_SESSION` in its environment, read from /proc as the `kriya-jail stop` broker reads it; the proxy's session is its
unjailed parent's, which the command can't change): one worker's command can't open another worker's test server
(403: "not a server this session's commands started … start yours on $PORT"). A jailed listener of **no** session (an
app backend's `kriya-jail run`) keeps the rule before. The server gives each session its own 20 ports
(`server/sessionports.ts`: `$PORT` = `$KRIYA_PORT_BASE`, 20000–29999, kept in `state/session-ports.json`) and workers are
told to start test servers there. Not covered: a process the engine starts outside the jail (an MCP server, the test
browser) is not limited by it, and a command can choose to clear `UPA_SESSION` for its own server (making it reachable
like an app backend's): that only exposes its own server, never another's.

* Enforced: TCP connects (Landlock), UDP/raw/SCTP/MPTCP sockets (seccomp), new unix sockets (seccomp), the refused
  addresses above for anything that goes through the proxy.
* Not enforceable inside the container without root/iptables per uid: DNS is not needed (the proxy resolves), but
  a jailed process that already holds a socket passed from outside could use it (none are passed); Landlock can't
  filter by destination address, so the proxy is the only way out. Engines (unjailed) keep full network.
* Kernel without Landlock ABI 4 (< 6.7): network falls back to "full" with the warning.

**The user's own services and extra hosts** (0.4.14): every **enabled** service in Settings → Models & services, of
any kind (speech, language model, embeddings, image, vision, video, other), is allowed exactly as its `host:port`,
IP addresses and `host.docker.internal` included: a command can call the speech server or local model the user saved,
not other ports on that machine or the rest of the LAN. Settings → Security & logins → Command jail → **"Extra hosts
commands may reach"** adds more (`host`, `host:port`, `*.domain`, an IPv4 address with its port; loopback never); the
assistant changes it only with the user's approval (`settings_change security.jail.extraHosts`). The card shows the
effective list: built in, `KRIYA_JAIL_HOSTS` from the container, the services, the extra hosts. The server writes the
services and the extra hosts to `state/jail-net.json` (its own file, 0644, in the sticky `state/`); `kriya-jail` reads
it at every command, before Landlock, and ignores it unless the server's user owns it and nobody else can write it, so
a change applies to the next command and a command can't add a host by writing its own list. An IPv4 literal is
allowed only when it is on the list; a listed name that resolves to loopback is refused when the proxy connects. A
refused host gets a 403 that names the place to add it.

**Canary**: `~/.aws/credentials` with fake keys, made by the entrypoint only where there is no `~/.aws` (a marker
file `~/.aws/.kriya-canary` says so; a user's real `~/.aws` stays hidden), agent-owned, readable by the jail on
purpose. The server watches it (`kriya-jail canary-watch`, inotify IN_OPEN/IN_ACCESS, run as `upa`) and
puts an alert in the master's inbox and the audit log on any open.

**Rules come from root**: `/opt/upa/jail/policy.json` (root 0644 in the image). Per session the server adds only
folders (`KRIYA_JAIL_RW`, `KRIYA_JAIL_OWN`), env names to keep (`KRIYA_JAIL_PASS_ENV`) and the network mode; a jailed
command that changes those and starts the jail again only narrows it (Landlock layers intersect), and
`KRIYA_JAILED=1` makes a nested start a plain exec.

**Processes a command leaves running (JAIL3, 0.4.15)**: every command gets its own Landlock domain, and with signal
scoping (ABI 6+) a process can signal only its own domain or one nested in it. That is what keeps a command from
signalling the engine, Kriya's processes, the browser or another worker's commands, but it also meant a server one
command started (`nohup python3 -m http.server 8471 &`) could not be stopped by the next one (`kill: (27069) -
Operation not permitted`, `pkill` the same) and lived until the container restarted. Domains can't be shared or
widened, so a broker outside them does it:

* **`kriya-jail stop PID|:PORT…`** (`-9`/`-KILL`/`-s SIG`, `--no-tree`), run as a command. The jail's parent (one per
  command, unjailed, already the network proxy) stays outside for every command of a session (`UPA_SESSION`, which
  the server sets in the engine's environment) and listens on a loopback control port with a random key
  (`KRIYA_JAIL_CTL=127.0.0.1:PORT/KEY`, Landlock lets the command connect to it). It signals the target, after pinning
  it with a pidfd, only when it is a **jailed** process (`KRIYA_JAILED=1` and no_new_privs) **of the parent's own
  session**, then what that process started (a `:PORT` is the process listening on it); it waits up to 3 s and says
  "stopped PID (command)". Refused: another worker's processes, the engine, Kriya's server and tools, the browser, an
  app backend (`kriya-jail run`: no session), a forged key. A command can't change the parent's session (it is the
  parent's environment); one that starts the jail again with the markers cleared gets a parent inside its own
  domain, which can't signal anything the command couldn't. Commands with no session (app backends, VS Code's
  terminal) run as before (no parent kept when the network isn't limited).
* **The hint**: in the jailed bash, `kill`, `pkill` and `killall` are wrapped (bash functions exported through the
  environment, so every bash in the command has them): same output and exit status, plus, when a process that exists
  was refused, `each command runs in its own jail … Stop it with: /opt/upa/jail/kriya-jail stop PID (or … stop :PORT;
  -9 to force)`.
* **`kriya-jail reap`**, run by the server as the session user (unjailed, so it reaches every domain): `--session NAME`
  when a worker finishes (when its report goes) or is stopped, and when the master starts a new conversation
  (compaction, clear); `--orphans --live NAMES --older-than D` every 30 minutes for jailed processes of sessions the
  server no longer runs (a restart, a crash), older than `KRIYA_JAIL_ORPHAN_HOURS` (default 6). TERM, 3 s, then KILL;
  the server's log names what ended. Not touched: unjailed processes, processes with no session (app backends: the
  server stops those itself), live sessions' processes.
* Limits: a process that clears its own environment (`env -i`) and leaves its parent's tree carries no session, so
  neither `stop` nor `reap` find it (it still can't signal anything outside its domain). A background process can't
  use `kriya-jail stop` after the command that started it ended (its parent is gone): run it as a command of its own.

**Degrade**: `kriya-jail status` (JSON: available, ABI, network, reason). No Landlock → commands run unjailed, the
server logs a WARNING once, the inbox gets one notice, and Settings shows a red "Command jail: unavailable" badge with the reason.
`KRIYA_JAIL=off` in the server env turns it off on purpose (same badge).

## SB1 (0.4.16): inside the container, everything but a protected set

The founder's rule: "other than engine keys, session tokens and the browser session, let Kriya canvases do whatever
they want, at least within the Kriya container". So from 0.4.16 the policy's `readWrite` is `/`: a command an engine
runs, and a canvas app's server (`kriya-jail run`), may read and write everything the container's file permissions let
its user (agent) write: every workspace, `/shared`, `$APP_DATA`, its home, `/tmp`. Run servers, install packages
(`pip install --user`, `npm install -g` go to `~/.packages`, first on PATH), write databases anywhere. File permissions
still apply (root's and the server's files stay theirs).

What stays blocked is written down in `docker/jail/policy.json` (`hide`, `protect`, and `why`: the plain words a
refusal gets). Paths with `${HOME}` = /home/agent, `${UPA_HOME}` = /agent:

| Path | Kind | Why |
|---|---|---|
| `${HOME}/.claude` | hidden as a whole **unless granted** (0.4.17: the master's commands get its plain data, see below) | Claude Code's sign-in, settings and sessions: only the assistant's own commands may use its memory and session data |
| `${HOME}/.claude.json` | hidden (no read, no write) | Claude Code's account and its MCP servers (they run commands outside the jail) |
| `${HOME}/.claude.json.backup` | hidden (no read, no write) | Claude Code's account and its MCP servers (they run commands outside the jail) |
| `${CLAUDE_HOME}/.credentials.json` | hidden (no read, no write) | Claude Code's sign-in |
| `${CLAUDE_HOME}/.claude.json` | hidden (no read, no write) | Claude Code's account and its MCP servers (they run commands outside the jail) |
| `${CLAUDE_HOME}/settings.json`, `settings.local.json` | hidden (no read, no write) | Claude Code's settings: they set its hooks and permissions, which run outside the jail |
| `${CLAUDE_HOME}/hooks` | hidden (no read, no write) | Claude Code's hooks: they run outside the jail |
| `${CLAUDE_HOME}/plugins` | hidden (no read, no write) | Claude Code's plugins: their hooks and MCP servers run outside the jail |
| `${CLAUDE_HOME}/ide` | hidden (no read, no write) | Claude Code's IDE connection tokens |
| `${CLAUDE_HOME}/backups` | hidden (no read, no write) | Claude Code's account and its MCP servers (backups; they run commands outside the jail) |
| `${HOME}/.codex` | hidden (no read, no write) | Codex's sign-in |
| `${HOME}/.gemini` | hidden (no read, no write) | Antigravity's sign-in |
| `${HOME}/.antigravity` | hidden (no read, no write) | Antigravity's sign-in |
| `${HOME}/.config/antigravity` | hidden (no read, no write) | Antigravity's sign-in |
| `${HOME}/.config/opencode` | hidden (no read, no write) | OpenCode's sign-in |
| `${HOME}/.local/share/opencode` | hidden (no read, no write) | OpenCode's sign-in |
| `${HOME}/.local/state/opencode` | hidden (no read, no write) | OpenCode's sign-in |
| `${HOME}/.pi` | hidden (no read, no write) | an engine's sign-in (Pi) |
| `${HOME}/.qwen` | hidden (no read, no write) | an engine's sign-in (Qwen Code) |
| `${HOME}/.ssh` | hidden (no read, no write) | your SSH keys |
| `${HOME}/.gnupg` | hidden (no read, no write) | your GPG keys |
| `${HOME}/.password-store` | hidden (no read, no write) | your password store keys |
| `${HOME}/.kriya-host` | hidden (no read, no write) | Kriya Host's keys |
| `${HOME}/.kriya-hosts` | hidden (no read, no write) | Kriya Host's keys |
| `${HOME}/.config/gh` | hidden (no read, no write) | GitHub's sign-in token |
| `${HOME}/.git-credentials` | hidden (no read, no write) | git's saved sign-ins |
| `${HOME}/.netrc` | hidden (no read, no write) | saved sign-ins (.netrc) |
| `${HOME}/.npmrc` | hidden (no read, no write) | npm's sign-in token |
| `${HOME}/.yarnrc.yml` | hidden (no read, no write) | yarn's sign-in token |
| `${HOME}/.docker` | hidden (no read, no write) | Docker's sign-ins |
| `${HOME}/.kube` | hidden (no read, no write) | Kubernetes credentials |
| `${HOME}/.config/gcloud` | hidden (no read, no write) | Google Cloud credentials |
| `${HOME}/.azure` | hidden (no read, no write) | Azure credentials |
| `${HOME}/.config/code-server` | hidden (no read, no write) | VS Code's settings and sign-ins |
| `${HOME}/.local/share/code-server/User/globalStorage` | hidden (no read, no write) | VS Code's sign-ins |
| `${HOME}/.local/share/keyrings` | hidden (no read, no write) | your keyring keys |
| `${HOME}/.pki` | hidden (no read, no write) | your certificate keys |
| `${HOME}/.mozilla` | hidden (no read, no write) | the browser's profile and cookies |
| `${HOME}/.config/chromium` | hidden (no read, no write) | the browser's profile and cookies |
| `${HOME}/.config/google-chrome` | hidden (no read, no write) | the browser's profile and cookies |
| `${UPA_HOME}/.one` | hidden (no read, no write) | Kriya's own settings, secrets and the vault |
| `${UPA_HOME}/state` | hidden (no read, no write) | Kriya's state: the session tokens and approvals |
| `${UPA_HOME}/tool-data` | hidden (no read, no write) | tools' private data (sign-ins, the browser) |
| `${UPA_HOME}/.provision` | hidden (no read, no write) | Kriya's setup files (they run as root) |
| `${UPA_HOME}/master/memory` | hidden (no read, no write) | the assistant's memory |
| `/vault-key` | hidden (no read, no write) | the vault's key |
| `/var/lib/kriya-browser` | hidden (no read, no write) | the browser's control socket |
| `/run` | hidden (no read, no write) | Kriya's platform secrets and sockets |
| `/var/run` | hidden (no read, no write) | Kriya's platform secrets and sockets |
| `/root` | hidden (no read, no write) | the system administrator's files |
| `${HOME}/.bashrc` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.profile` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.bash_profile` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.bash_login` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.bash_logout` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.zshrc` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.zprofile` | write-protected (readable) | a shell start file: it runs outside the jail |
| `${HOME}/.npm-global` | write-protected (readable) | the engines' programs (Claude Code): an engine runs outside the jail with its sign-in |
| `${HOME}/.local/bin/agy` | write-protected (readable) | an engine's program (Antigravity): it runs outside the jail with its sign-in |
| `${HOME}/.local/share/agy` | write-protected (readable) | an engine's program (Antigravity): it runs outside the jail with its sign-in |
| `${UPA_HOME}/master` | write-protected (readable) | the assistant's instructions (CLAUDE.md) and memory |
| `${UPA_HOME}/skills` | write-protected (readable) | the assistant's skills (instructions it follows) |
| `${UPA_HOME}/skills-plugin` | write-protected (readable) | the assistant's skills (instructions it follows) |
| `${UPA_HOME}/trash` | write-protected (readable) | Kriya's trash (only Kriya moves things in and out) |
| `${HOME}/.gitconfig` | write-protected (readable) | git's settings: git also runs outside the jail (the engines run it) |
| `${HOME}/.config/git` | write-protected (readable) | git's settings: git also runs outside the jail (the engines run it) |
| `${HOME}/.local/lib` | write-protected (readable) | Python packages Kriya's own tools load outside the jail (install yours with pip install --user: they go to ~/.packages) |
| `${HOME}/.node_modules` | write-protected (readable) | Node packages loaded outside the jail |
| `${HOME}/.node_libraries` | write-protected (readable) | Node packages loaded outside the jail |
| `${HOME}/.local/share/code-server` | write-protected (readable) | VS Code's extensions and settings: VS Code runs outside the jail |
| `${CLAUDE_HOME}/agents` | write-protected (readable) | Claude Code's subagents: they can carry hooks and MCP servers, which run outside the jail |
| `${CLAUDE_HOME}/commands` | write-protected (readable) | Claude Code's slash commands: they can carry hooks, which run outside the jail |
| `${CLAUDE_HOME}/skills` | write-protected (readable) | Claude Code's skills: they can carry hooks, which run outside the jail |
| `${CLAUDE_HOME}/output-styles`, `CLAUDE.md`, `rules` | write-protected (readable) | Claude Code's standing instructions for every session |

### 0.4.17: ~/.claude narrowed to the sign-in, settings and hooks

The founder (9 Dec): "relax this and narrowly protect only the settings and hooks". Until 0.4.17 the whole `~/.claude`
was hidden, so the master's shell couldn't edit its own memory index
(`~/.claude/projects/-agent-master/memory/MEMORY.md`), although Claude Code's own Read/Edit tools could.

`${CLAUDE_HOME}` stands for every Claude Code home: `~/.claude`, and the one the server grants. The server names a
session's Claude Code home in `KRIYA_JAIL_ENGINE_HOME` **only for a session that keeps Claude Code's memory** (the
master: `~/.claude`, or its `state/sessions/master/claude-local` on a local model). kriya-jail accepts only a real
folder (not a link) that is a home's `.claude` or a `<UPA_HOME>/state/sessions/<name>/claude-local`, and ignores
anything else. A granted home is not hidden as a whole: the session's commands read and write its plain data
(`projects/` with the memory and transcripts, `todos/`, `plans/`, `shell-snapshots/`, `keybindings.json`,
`history.jsonl`…), never the hidden `${CLAUDE_HOME}` entries above, and they read but can't change the write-protected
ones. Nothing new can be made directly in the home (it holds protected entries), so a command can't add a
`settings.local.json` or a `hooks/` folder that isn't there; nor rename, hard-link or link its way to one (a link out
of a home inside `state/` grants nothing: the rules for it are carved inside it only). The state folder around a
claude-local (tokens, approvals, the session's MCP config) stays hidden.

Why `agents/`, `commands/` and `skills/` are write-protected: Claude Code loads them into every session and each can
carry `hooks` in its frontmatter (a subagent also `mcpServers`), which run outside the jail; they hold no secrets, so
they stay readable. `CLAUDE.md`, `rules/` and `output-styles/` steer every session as the master's own `CLAUDE.md`
does, so they are protected the same way. `keybindings.json` is harmless and writable. Managed settings
(`/etc/claude-code`) are root's: file permissions keep them, as before.

**Workers (DT3)**: a worker keeps no Claude Code memory (auto-memory off), so the server grants nothing and its
commands keep the old rule: `~/.claude` hidden as a whole. A worker can't write the master's memory or read its
transcripts; canvas apps and VS Code's terminal get no grant either. Claude Code's own file tools get the matching
deny rules (`claudeDenyRules`: the sign-in, `~/.claude.json`, `ide/` and `backups/` neither read nor written;
settings, hooks, plugins, agents, commands, skills and the instructions never written; a worker's never write
`~/.claude/projects`).

Kriya Host (host machines) is unchanged: its always-blocked list (`host/sandbox.go`) never listed `~/.claude` (a
host job's Claude Code runs inside the guard and needs its home read-write), and the host workers' deny rules name only
`~/.claude/.credentials.json`.

A folder that holds a protected path (the home, `/agent`) gets no rule of its own (Landlock grants folders, never
"all but"): its existing folders are writable, but nothing new can be made directly in it. The entrypoint makes the
folders that need to exist (`~/.packages`, `/agent/app-data`).

**No silent refusals.** kriya-jail keeps a command's error output as it is and, after a line that says a path was
refused (Permission denied, EACCES, EPERM, read-only), adds one line in plain words, e.g.
`kriya-jail: writing to /home/agent/.codex/auth.json was blocked: it's protected (Codex's sign-in)` (or that file
permissions, not the jail, refused it). The assistant reads it in the command's output; it is also a `denied` file
event in `state/logs/jail.jsonl`, which the server posts in the chat once per path (jailboot.ts). A canvas app's log
gets the same words on the canvas's error page and in `canvas_show` / `canvas_check`.

**Not changed:** the network rules for Kriya itself (the panel's ports, JAIL4's per-session loopback; the allow-list is gone, see Network), the secret
environment, signals (JAIL3), the canary. **Host machines are not affected:** Kriya Host's guard (bubblewrap/Landlock,
approvals) has its own policy (server/hosts/guard.ts, host/), and this file is only in the container. Since 0.4.17-dev.4
that guard limits files only (the network and Docker open, its seccomp filter trimmed to the file-view rules, the key
files hidden: docs/HOST.md "The guard"); this jail keeps its full seccomp list and network rules.

## The engine's own user (SEC1 follow-up)

The jail holds commands; the engine process is the agent user unjailed. So the server's state is now closed to that
user too:

* `state/state.json` (approvals, every session's bearer token) is upa 0600. `state/`, `state/sessions` and each
  Claude session's folder are upa's and **sticky** (agent still adds its own files — its hooks' — but can't remove,
  replace or move the server's: a rename in the same folder needs no write permission on what is moved, only on the
  folder, so sticky is what stops it).
* A Claude session's settings (its hooks) and MCP config are in `<session>/conf/` (upa 0750, files 0640): Claude Code
  reads them, agent can't change them. The MCP config says `Authorization: Bearer ${UPA_TOKEN}` (Claude Code expands
  it from its environment; checked on 2.1.337): the token is only in the engine's environment, which the jail
  clears for its children and Landlock's ptrace rule keeps them from reading. Codex, OpenCode, Pi and Qwen already
  took it from the environment.
* The env file a session's shell reads once moved to `<session>/run/` (group-writable, not sticky), so the shell can
  still remove it.
* Upgrade from 0.4.11: the entrypoint gives `state/` (and session folders) to upa; the server, finding state.json
  as 0.4.11 left it (0664), makes it 0600 and **replaces every session token** (a token read before the upgrade is
  worthless); sessions restart once (a token change is part of their config hash).
* Not done: Antigravity's `mcp_config.json` still holds its session's token (agent-readable: agy's env expansion not
  verified); Codex's/agy's/OpenCode's config files stay in folders the engine writes.

### Where file permissions aren't enforced (Docker Desktop)

The engine's own user is kept out by file permissions, and Docker Desktop's bind mounts (Mac, Windows) don't enforce
them for a non-root user: there the agent could read `state.json`, `.one` and the browser profile however they are
owned (the jail still denies them to commands). The entrypoint probes it (root writes a 0600 file in each of those
folders, the agent tries to read it: `KRIYA_ONE_PERMS`, `KRIYA_ONE_PERMS_OPEN`, `KRIYA_ONE_VOLUMES`); the Command jail
card shows **File protection: on/off**; Claude Code's deny rules (`Read(//agent/state/**)`, `.one`, the browser
profile) then apply even without the jail. The fix is the installer's: those folders on Docker volumes there
(INSTALL-ONE.md, "Docker Desktop: Kriya's own files on Docker volumes").

## What it does not do (said plainly)

* The engine processes are not jailed (by design): a prompt-injected engine can still use its own file tools.
  Extra layer added: Claude sessions get `permissions.deny` Read/Edit/Write rules for the hidden folders.
* `sudo upa-install apt …` can't run from a jailed command (no_new_privs blocks setuid): ask the user, who adds it
  in ⋯ → Terminal (the developer terminal, unjailed: `apt install <name>`; developer-terminal.md).
* User secrets saved in Settings → Secrets (e.g. `GH_TOKEN`) reach commands only when ticked "Commands may use
  this" (off by default, including for secrets saved before 0.4.12).
* GH1 (0.4.17): Settings → Accounts → GitHub. The jail's parent also answers `{"op":"credential"}` on the control
  port: only to `git-credential-kriya` started by git's https transport (or the `gh` wrapper for API commands), checked
  from /proc, never with HTTP tracing, TLS changes or another proxy in that git command; it then asks the server with
  the session's token. The token is never in a command's environment or files. See [GITHUB.md](GITHUB.md).
* Not jailed, by design: ⋯ → Terminal (the owner's developer terminal, developer-terminal.md).
* Not jailed, by design or for now: the VS Code terminal (the user's own; the assistant types into it only with the
  user's setting on), VS Code's commands (`code_run`), Kriya's bundled tools' backends and every MCP server an engine
  starts — the web-browser MCP server, its canvas backend and guard, `server/vault.ts`/`otp.ts` must stay unjailed:
  they use the broker's socket and `sudo -n -u kriya-browser` (no_new_privs would refuse it). Checked: an MCP server
  Claude Code starts runs without no_new_privs.
* `npm install -g` into `~/.npm-global` is refused (it would let a command replace the engine binary); `npx` works.
* Project-level `.claude/settings.json` hooks in a work folder: Landlock can't protect a file that doesn't exist yet
  inside a writable folder, so Claude sessions run with `--setting-sources user` when the jail is on (project/local
  settings ignored; Kriya's settings come from `--settings`).
