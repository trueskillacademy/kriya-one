# The command jail (retired)

Kriya One 0.4.12 to 0.4.17 ran in a container and held the assistant's commands in **kriya-jail**, a small Go
program (Landlock + seccomp, an HTTP proxy, a separate session user, the container's firewall). The native-only
release retired it together with the container: Kriya One now runs on this computer as a user service, and the same
job is done by the **native guard**. The old design is in the git history of this file.

## The native guard

| Part | Where | What it does |
|---|---|---|
| OS sandbox | `server/nativeguard.ts` | Bubblewrap + seccomp (and a `systemd-run --user --scope` for limits) on Linux, Seatbelt on macOS, a Job Object and a restricted token (`kriya-win-guard.exe`, `host/cmd/kriya-win-guard`) on Windows. Read-write only on the session's folders, the instance's shared and tmp folders and the shares you allowed read-write; system folders read-only; key files hidden everywhere (SSH/GPG keys, cloud and git credentials, browser profiles, password stores, Kriya's own secrets, vault, state and env) |
| One guard for every engine | `server/engineguard.ts` | Claude Code, Codex, Antigravity, OpenCode and the open-source harnesses start inside an *engine* plan (their own sign-in and config folders read-write); each command they run goes through `bin/kriya-native-shell.mjs` into a stricter *shell* plan: no engine sign-in, secret environment variables cleared, caches in its tmp, a process cap, the master's own folder read-only. Fails closed: with no usable sandbox, the session doesn't start and the message carries the fix |
| Egress proxy | `server/egressproxy.ts` | guarded commands get `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` pointing at a loopback proxy. Every request is resolved first and refused when any address is cloud metadata / link-local, the LAN (unless allowed: `KRIYA_EGRESS_LAN=allow`) or loopback other than Kriya's own ports; the web is open. `KRIYA_EGRESS_ALLOW=host,*.example.com` turns it into an allowlist |
| Claude Code deny rules | `claudeDenyRules` in `server/jail.ts` | Claude Code's own file tools are refused the folders the guard hides from commands (the sign-in, `~/.claude.json`, settings, hooks, plugins, agents, commands, skills; a worker never writes `~/.claude/projects`). Defence in depth; the wall is the OS guard |
| Vault key | `server/keychain.ts` | the vault's key in the macOS login Keychain, Windows DPAPI or the Linux Secret Service (a 0600 file where there is no session keyring) |

Settings → Security shows the guard's state on this computer, the key store and the limits below.
`kriya-native.sh check` (Windows: `kriya-native.ps1 check`) checks the sandbox before an install.
`KRIYA_NATIVE_GUARD=unguarded` (`--unguarded`) opts out explicitly; it is never a silent fallback.

## What it does not do (said plainly)

- The egress proxy covers proxy-aware clients (curl, git, npm, pip, Node and Python HTTP libraries, the engines). A
  program that ignores `*_PROXY` and opens raw sockets is not stopped by it; there is no per-process firewall without
  root.
- On macOS, Claude Code's own process is not wrapped (it keeps its sign-in in the login Keychain, and a profile that
  reaches `securityd` would let its commands read Keychain items). Its commands are wrapped, and its file tools are
  fenced by `claudeDenyRules`. `KRIYA_NATIVE_ENGINE_GUARD=off` turns the engine-level wrap off everywhere; the
  command guard stays.
- Where a sandbox can't nest (Seatbelt, the Windows token), a command runs in the engine's sandbox with the same
  environment scrub rather than a stricter one of its own.
- Ubuntu 24.04's AppArmor can block unprivileged user namespaces, which Bubblewrap needs: the guard reports
  "blocked" with the one-line fix rather than running unguarded.
- Kriya Host machines have their own guard (`host/`, `server/hosts/guard.ts`, [HOST.md](../HOST.md)).
