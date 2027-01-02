# Kriya Host: run host workers on any machine

Kriya Host lets another computer (a desktop, a GPU box, a laptop) join a Kriya install with **one command**, so the
agents can run host workers there: Claude Code in tmux (on Windows in a pseudo-console, ConPTY), as that machine's
normal user, with that machine's own Claude login, and **task jobs**: a fixed script (PowerShell on Windows, sh
elsewhere) run once in the job folder, no AI session. The machine connects **outward** to Kriya over HTTPS and keeps a WebSocket open. Kriya never connects to it:
no SSH, no open port on the machine, nothing to configure on its firewall. It only needs to reach Kriya's address.

```
 machine (desk)                                         Kriya (launchpad)
 ┌───────────────────────────────┐   wss://<kriya>/host/connect    ┌───────────────────────────────┐
 │ kriya-host run  (user service)│ ───────────────────────────────▶│ hostlink.ts                   │
 │   hello: OS, CPU, RAM, GPU,   │   bearer: machine key           │   machines, join codes, calls │
 │   Docker, disk, tmux, jobs,   │◀─── call {op, args} ────────────│ hostworkers.ts                │
 │   result {ok, result|error}   │──── result ────────────────────▶│   the same turn loop as on    │
 │                               │                                  │   this host / over ssh        │
 │ tmux -L kriya-host            │   GET/PUT /host/files/<ticket>   │                               │
 │   upa-hw-<id>: claude …       │◀───── tar of the job folder ────▶│ shared/<job folder>           │
 │   (cwd ~/kriya-jobs/<folder>) │   POST /hw/mcp (worker's token)  │                               │
 │                               │──── progress / ask / finish ───▶│ → the agent's inbox           │
 └───────────────────────────────┘                                  └───────────────────────────────┘
```

## Adding a machine

1. In the launchpad: **Settings → Machines… → Add machine** (owner or admin). Kriya makes a **join code**
   (`XXXX-XXXX-XXXX`, one use, expires after 1 hour; only its SHA-256 is stored) and shows the command:

   ```sh
   curl -fsSL https://<kriya>/host/install.sh | sh -s -- --join XXXX-XXXX-XXXX
   ```
   ```powershell
   & ([scriptblock]::Create((irm https://<kriya>/host/install.ps1))) -Join XXXX-XXXX-XXXX
   ```

   With Node.js on the machine (any OS), from the Kriya portal:
   `npx -y https://getkriya.in/kriya-host.tgz join https://<kriya> XXXX-XXXX-XXXX` (downloads the binary, checks
   it against the portal's SHA256SUMS, joins and starts the service; `start|stop|status|update|uninstall` later). See
   [KRIYA-HOST-NPX.md](KRIYA-HOST-NPX.md).

   Without a browser at hand: `node launchpad/server/main.ts host-join-code [label] [https://<kriya>]` on the host
   (in the container: `docker exec -u "$(id -u)" kriya-launchpad node /opt/kriya/launchpad/server/main.ts host-join-code desk https://<kriya>`).

2. On the machine, **as its normal user** (not root), run the command. `install.sh`:
   - downloads `kriya-host` for its OS and architecture to `~/.kriya-host/bin/` (from `/host/bin/`, served by the
     launchpad: no third-party download);
   - `kriya-host join` trades the code for the machine's own **machine key** (`kh_…`, 256 bits), kept in
     `~/.kriya-host/config.json` (0600) on the machine and only as a SHA-256 in Kriya;
   - `kriya-host start` (alias `install-service`; `join` runs it itself unless `--no-start`) installs the user service: **systemd --user** (`kriya-host.service`,
     `KillMode=process` so jobs survive a restart of the service; it tries `loginctl enable-linger` and says so if that
     needs sudo), a **LaunchAgent** on macOS (`ai.kriya.host`), a **logon task** on Windows (`KriyaHost`). Those names
     are the machine's own `~/.kriya-host`'s: another `KRIYA_HOST_HOME` gets a service named after its folder (or
     `KRIYA_HOST_UNIT`), and a service of that name that belongs to another folder is left alone unless `--replace`
     (docs/KRIYA-HOST-NPX.md, "One service per folder");
   - `kriya-host status` prints what it reports (with `serviceInfo`: the service and the folder it belongs to), and says clearly when Claude Code is not signed in or tmux is missing
     (task jobs run without either).

   Options after `--join <code>`: `--name <id>` (default: from the label or the hostname), `--root <folder>` (the only
   folder jobs may use, default `~/kriya-jobs`), `--claude <path>` (the Claude Code command, default `claude` on PATH;
   a wrapper the owner set up works too), `--url` (Kriya's address; the script already has it).
   Run the same command without `--join` to update the binary and restart the service.

### Cleaning up (HY1)

Settings → System → Disk. `POST /api/one/machines/<id>/leftovers` (the signed-in user on the page only; the assistant has
no tool for it) → `server/hosts/leftovers.ts` → op `leftovers` (`host/leftovers.go`), actions list, remove, restore, purge.

- **What is offered**: a job folder Kriya Host made (it writes `<Kriya Host folder>/folders/folder-<hash>.json` with the
  folder's device and inode when it makes one); `jobs/<job>` of an ended job; a harness version that `installed.json` and
  the program link no longer name; `.dl-*` of an install that broke off. All unused for a day; a job this Kriya One
  doesn't list, for 14 days. Kriya Host makes no git worktrees and records no scratch renders, so those are not listed on
  their own; a worktree inside a job folder is checked with the folder.
- **What is kept**: anything of a worker that runs, can be continued (a finished AI worker, until it is stopped), or whose
  report or copy is not through; a folder not copied back whole, or with any change (mtime or ctime) since the last copy
  began; git work not committed, not pushed, stashed, or hidden from `git status`; a worktree elsewhere that needs it; a
  folder with an open file or a program in it, a mount, or an unreadable part; a folder another Kriya Host used.
- git is asked with no global settings, and only when every key in the repository's own config is on a list of harmless
  ones: a worker could have written one that runs a program.
- **Removing**: only ids of the list that was shown, once, within 30 minutes. The machine gets the workers as they are
  now, checks everything again and compares a fingerprint (names, sizes, dates, inode). It renames the folder into
  `<job root>/.kriya-trash/` or `<Kriya Host folder>/trash/files/`, reads it once more there, and puts it back if anything
  differs. No rename possible (another disk): it stays. Links are never followed.
- After 7 days Kriya Host deletes what is in its own trash records, nothing else in those folders. Audit:
  `host.leftovers.approved`, `.trashed`, `.restore`, `.purge`.
- Symlinks are not part of the copy to Kriya One, so a link in a job folder is lost with it (what it points at is not).
- Windows: a folder in use can't be renamed, which is the check there; a file rewritten in place with its old date set
  back is not noticed.

### Updates (KH1, 0.4.15)

Kriya One keeps Kriya Host on its machines at its own version (`server/hosts/hostupdate.ts`; Settings → Devices →
Machines → "Keep Kriya Host up to date automatically", on by default, `machines.autoUpdateHost`). A machine whose
Kriya Host is older than the server is updated when it is idle (no host worker or task job of this Kriya One running
there), one machine at a time; the first one of a version is the canary, and any failure pauses the rest until the
owner resumes them. The check runs at start, when a machine joins, rejoins or reconnects, and every 5 minutes.

A development build (`git describe` names such as `0.5.11-7-gabc1234`, a bare commit, `dev`, anything `-dirty`; not a
published pre-release) is left out of that (KH2, `devBuild` in `hostupdate.ts`). The machine's state is `dev` and `offer`
names the latest version on the portal, with `change` newer, older, same or unknown. `POST …/update-host` then needs
`version` (the one offered) and, for older or unknown, `downgrade: true`; else it answers 409. It is finished only when
the machine reports exactly that version. A failure there does not pause the other machines.

The update is a task job running the install command with:

    … | sh -s -- --url <kriya> --portal <portal> --version <v> --sha256 <hex> --check-token <t> --wait 180

`<portal>` is `KRIYA_PORTAL_URL` (default https://getkriya.in), never anything from a request; `<hex>` is the
binary's line in `<portal>/host/<v>/SHA256SUMS`, read by the server. install.sh downloads
`<portal>/host/<v>/kriya-host-<os>-<arch>`, refuses it unless its SHA-256 is `<hex>` and `kriya-host version` says
`<v>`, keeps the running binary as `kriya-host.prev`, swaps it in and restarts the service. It then polls
`<kriya>/host/update-check/<t>` (202 waiting, 200 once the machine said hello with `<v>`); after `--wait` seconds
without a 200 it puts `kriya-host.prev` back, restarts it, and POSTs `{"failed": "<reason>"}` there. The token is
random (128 bits), kept only as its SHA-256, and only reveals or ends that one update. The server also marks an
update failed after 10 minutes without the rejoin while the machine is online (a later word from the machine corrects
it). A failed machine isn't retried by itself for that version (Update
now retries it; a newer Kriya One starts a new rollout). Audit: `host.autoupdate.start`, `.ok`, `.failed`,
`.resumed`; the master's inbox gets failures only. State: `host-updates.json` beside `host-machines.json`.

**An update that is cut off (HOST-UPD1, 0.5.9)** ends finished or rolled back, and is reported:

- install.sh writes `<Kriya Host folder>/update.json` (0600: `state` swapping | waiting | rolling-back | failed, `from`,
  `to`, the token, its pid, the reason) from the swap until the verdict. A service that doesn't start is tried again (4
  times), then rolled back; TERM, INT and HUP roll back; time without a network doesn't count toward `--wait` (at most
  30 minutes, then it rolls back); a stalled download is given up and tried again; a script that arrives only in part
  runs nothing. `kriya-host.prev` is never replaced by a program that hasn't proved itself.
- A report that can't be sent is tried for 25 minutes, then stays in update.json.
- When install.sh itself is gone (killed, the computer restarted), the Kriya Host that runs then takes over
  (`host/updateguard.go`): connected → finished; started more than 5 times, or 3 minutes without a connection although
  Kriya One answers → the previous program goes back; a report that is left is sent. macOS and Linux; not Windows.
- On a Mac the LaunchAgent is loaded only once the old one is gone, and tried again when launchctl refuses.
- Kriya One shows **Waiting for <machine>** (`waiting-back`) for a machine that is offline during its update, for as long
  as it takes; the inbox hears it once (audit `host.autoupdate.waiting`). The others wait; Resume lets them go on. Back
  with the old version, its job's `jobstate` says how it ended (also for a Kriya Host older than 0.5.9).

**The right folder, and the real reason (HOST-UPD2, 0.5.10)**

- The update's job is named `hwupd…`. install.sh and install.ps1 take the Kriya Host folder from it
  (`HW_STATE=<folder>/jobs/hwupd…`, set by every Kriya Host since 0.5.0) and the service name from that folder's
  config.json; no other folder is looked at. A job with another name (a host worker) never counts as an update job.
- When that config.json names another address than `--url` (the one the running Kriya Host uses), or has no valid join,
  the update stops before any change: a restart would lose the computer. The row says so. To repair it in the same
  folder, put `KRIYA_HOST_HOME=<folder> KRIYA_HOST_HOME_EXPLICIT=1` before `sh` in the join command.
- Every other early end is reported too: by the installer, or by its last line, read from the job. Keys, tokens, join
  codes and sign-ins are taken out. "Cut off" is left for a job that was killed, timed out or never ran.
- An update never makes a new Kriya Host folder.
- A join into the folder of a Kriya Host that is joined to another address is refused before the code is spent, in a job
  or not (`kriya-host join`, install.sh, install.ps1), unless `KRIYA_HOST_HOME_EXPLICIT=1`. Joining again to the same
  address, or after a removal, works as before; without `KRIYA_HOST_HOME` another Kriya still gets a folder of its own.

The portal serves the last 3 Kriya Host versions (`scripts/portal-copy.sh` keeps the copied `host/<v>/` and the 2
newest already there, each checked against its SHA256SUMS; `KRIYA_HOST_KEEP` changes the count), so a Kriya One up to
two releases behind the newest can still update its machines. An older one's machines show "Waiting for the Kriya
portal" (not a failure) until it is updated.

Windows (`install.ps1 -Portal -Version -Sha256 -CheckToken -Wait`, the same checks with `Get-FileHash`) isn't
updated automatically yet: the row shows "update by hand" with the command, and Update now runs it as a task job. A
Kriya Host without task jobs (before 0.4.8) shows the command too.

**The guard (HS1): files only.** Since 0.4.17-dev.4 (the founder's decisions of 9 Dec 2026, "open by default, hide
only real secrets") a guarded host worker runs any command, with the full network and Docker, with no approval. The
guard limits what it sees of the files: its job folder, the folders the owner gave the machine (Settings → Machines →
Guard; `~` is the whole home) or the brief asked for (`machine_folders`, one approval), the harness's runtime and the
read-only system paths. The **key files** are hidden even inside a folder given (`host/sandbox.go` `keyFiles`):
SSH and GPG keys and their agents' sockets, Claude Code's credentials (`~/.claude/.credentials.json`, the token file),
git's sign-ins (`~/.git-credentials`, credential stores, `~/.netrc`; not `gh`'s hosts since GH2b), Kriya's own keys and tokens
(`~/.kriya-host*`, each Kriya One's `kriya-one.env` and state), browser profiles, cloud credentials and password
stores. Shell start files, npm/yarn tokens and other engines' sign-ins are not key files.
GitHub (GH2, docs/kriya-one/GITHUB.md): the guard gives a job Kriya's GitHub sign-in without the token touching the
machine's disk: git's helper `kriya-host git-credential` (through `GIT_CONFIG_COUNT/KEY/VALUE` in the job's environment)
and a `gh` wrapper ask the guard on a loopback port; the guard checks the asking process from `/proc` (git's own https
transport, a process of this job, no tracing, TLS or proxy overrides) and asks Kriya One (`POST /host/git-credential`,
the machine's key), which checks and audits it. A machine's own GitHub login (`~/.config/gh`, no longer hidden: GH2b has no setting) is used first when it has
one; Kriya's sign-in is the fallback.
**With Docker, workers can reach everything on this machine, including the hidden key files** (Docker can do what
root can; the founder chose it open, with no switch). On Linux the seccomp filter keeps only what the file view needs:
no mount family, `open_by_handle_at`, keyrings, `io_uring`, `TIOCSTI`/`TIOCLINUX`, other architectures' numbers, and
under Landlock no new Unix sockets (agents, the session bus, `systemd --user`, Kriya Host's tmux server; Docker goes
through a bridge). Landlock can only allow, so in a granted folder that holds a key file (the home, `~/.config`) a
worker can change what is there but not create a new entry directly in that folder; bubblewrap has no such limit.
Kriya One still sends `network: "full"` and `docker: true` for a Kriya Host older than 0.4.17-dev.4.

**Minimum Kriya Host.** `guard.ts` `MIN_HOST_VERSION` names the oldest Kriya Host a risky feature is safe with: the
guard on bubblewrap needs 0.4.13 (the 0.4.12 bug stopped every job there). A machine below it gets guard state
`outdated` and guarded host workers there are refused with a message naming the version; its row warns.

3. The machine shows up in **Settings → Machines** as online, with: OS/arch, hostname, user, CPU cores and model, load,
   RAM, GPUs (nvidia-smi), Docker (`docker info` works), disk free in the job root, tmux, the job kinds it runs
   (`jobs: ["claude","task"]`, `pty: "tmux"|"conpty"`, `shell: "sh"|"powershell"`; an older kriya-host reports none of
   these), Claude Code (path, and whether it is signed in), the job root, online since / last seen, running jobs.
   Capabilities are re-sent every 30 s.

## Who may use it, and its limits

- **Who:** an agent may run host workers on a joined machine when the agent's owner is the machine's owner (the
  admin who added it), an admin, or one of the staff listed on the machine (checkboxes in Settings → Machines). The
  agent also needs its own "May request host workers" setting (Settings → Network), and its "Ask me before each host
  worker" rules apply unchanged. `GET /agent-api/machines` lists only the machines its owner may use, with
  `notReady` (offline, no tmux, Claude Code missing or not signed in), `notReadyTask` (why a task job can't start) and
  `jobs` (the kinds it can take right now).
- **Folder confinement:** the machine decides its job root at join time (`--root`); kriya-host refuses any folder
  outside it, also through symlinks. A job's state (settings, MCP config with the worker's token, status) is in
  `~/.kriya-host/jobs/<id>/` (0700).
- **sudo is off:** every job gets Claude Code deny rules for `sudo`, `su`, `pkexec`, `doas`. A brief with
  `allow: ["sudo"]` is refused on a machine unless an admin turned on **Allow sudo with an approval** for it, and
  even then it needs the user's approval (the usual host-worker rule).
- **The calls:** Kriya can't run arbitrary commands on the machine. kriya-host answers a fixed set: `health`,
  `prepare` (write the job's `mcp.json`/`settings.json`, make the folder), `start` (its own `claude` with the flags
  Kriya sends, in tmux, in the folder), `tmux` (only has-session, capture-pane, display-message with one format,
  send-keys with named keys, load-/paste-buffer, kill-session and set-option history-limit, each on the job's own
  session `upa-hw-<id>` and buffer), `pane`, `stopfile`, `clearstop`, `syncin`, `syncout`, and for task jobs `task`
  (the script, written to the job's state folder and run in the job folder, with a timeout), `jobstate` (running,
  exit code, the end of its output), `jobkill`; and (0.4.15, proto 2) `worker.transcript`, a host worker's own
  Claude Code session, paged (below).
- **Claude login:** the machine owner's own `claude` + `/login`. kriya-host only checks that a login exists (the file
  `~/.claude/.credentials.json`, the macOS keychain item without reading it, a token in the service's environment, or a
  launcher given with `--claude`); it never reads or sends it. Not signed in → jobs are refused with "Claude Code on
  <machine> is not signed in: its owner runs `claude` there and /login".
- **Claude token file** (for unattended machines): a stored claude.ai login reaches a time limit, after which every
  job stops with "Login reached its time limit · Please run /login". A long-lived token from `claude setup-token`
  avoids that: the owner puts `CLAUDE_CODE_OAUTH_TOKEN=<token>` in a file only they can read (`chmod 600`) and
  kriya-host gives it to each Claude Code job as it starts (read afresh each time, so a new token needs no restart).
  The file: `kriya-host join --claude-token-file PATH`, else `$KRIYA_HOST_CLAUDE_TOKEN_FILE`, else
  `~/.config/claude-token.env` when it exists. The token goes through the job's environment only: tmux jobs start
  through `kriya-host claude-exec <file> -- claude …`, supervisor jobs get it from jobd; it is never on a command line,
  in spec.json, in the caps or in a log. The caps say `login: "tokenfile"` and `tokenFile: {path, ok, error}`; a file
  others can read, or without a token line, is not used (the error says why). The caps also carry `claude.version`.
- **Login expired:** a job whose screen ends a turn on "Login reached its time limit / Login expired / OAuth token
  revoked · Please run /login" is reported at once as `blocked: Claude login expired` (with how to fix it), its
  prompt kept; `message_host_worker` continues it once the login works again.
- **Audit:** `_launchpad/audit.jsonl` gets `host.join-code`, `host.joined`, `host.join-refused`, `host.connected`,
  `host.disconnected`, `host.update`, `host.revoke`, `host.forget`; every job is in `host-workers-audit.jsonl` with
  its machine, as before.
- **Revoke** (Settings → Machines → Revoke, or `main.ts host-revoke <id>`): the key stops working at once, running
  jobs there are stopped (their agents are told), the socket closes with 4401, and kriya-host marks itself revoked and
  exits without restarting. To come back the machine needs a new join code. Remove deletes the revoked record.
  On the machine, `kriya-host uninstall` removes the service and the key.

## Jobs

`spawn_host_worker` with `target: "<machine id>"` (the agent's existing verb) runs there. The folder is one **inside
the shared folder** (`/shared/…` as the agent sees it; default `/shared/host-jobs/<name>`), because the machine
doesn't share a disk with Kriya:

1. Kriya checks the machine is online and ready, writes the job's state there (`prepare`), and copies the folder in:
   a one-time ticket, `kriya-host` downloads `GET /host/files/<ticket>` (bearer: machine key) and unpacks it into
   `<root>/<same relative path>`.
2. `start`: Claude Code in tmux (`tmux -L kriya-host attach -t upa-hw-<id>` on that machine to watch), with the same
   brief template as other host workers (where it runs, the copied folder, the machine's rules). It reports with the
   upa MCP tools to `https://<kriya>/hw/mcp` (its own token), so progress, ask_master and finish reach the agent the
   same way. The Stop hook and status line are `kriya-host hook …` (no bash or jq needed).
3. Messages, nudges, the screen (`get_host_worker` with `screen`) and stop go over the socket.
4. On `finish`, Kriya copies the folder back (`PUT /host/files/<ticket>`) into the shared folder, then tells the
   agent: `… Folder (on desk): /home/u/kriya-jobs/host-jobs/x, copied back to /shared/host-jobs/x (n files)`.

Copies: folders and regular files only (symlinks, hard links and devices are skipped both ways), never outside the
folder (`..`, absolute paths refused), never written through a symlink already in the destination, at most
`LP_HOST_SYNC_MAX_MB` (default 2048) per copy. Back means new and changed files; nothing is deleted on either side.
`extra_dirs` are refused on a joined machine. A machine that goes offline mid-turn: the turn keeps waiting (up to the
usual 4 hours) and resumes when it is back; the job itself keeps running in tmux there.

### How many at once (0.4.14)

There is no fixed limit (0.4.13 refused a seventh host worker of an agent). In Kriya One, **Settings → Devices →
Machines → "Most host workers at once"** (`machines.maxHostWorkers` in `settings_list` / `settings_change`, approval
none) sets one: 0 is no limit, the default, also after an upgrade (a `settings.json` from 0.4.13 has no such key).
Over a limit the user set, a new host worker is not refused: it gets status `queued`, the spawn's `note` and
`get_host_worker`'s `queuedBecause` say why, and it starts by itself, oldest first, when one ends (the master gets a
"started" message). Messages to it wait and go in with its brief; `stop_host_worker` takes it off the queue. Task jobs
never count and never wait. **"Wait while a machine is low on memory"** (`machines.lowMemoryGuard`, off by default)
also queues a new host worker while its machine reports under 2 GB available (`LP_HOST_MIN_FREE_MB`; a joined
machine's heartbeat, `/proc/meminfo` for the host itself; unknown: it doesn't wait). What waits is looked at every 5 s
and whenever one ends or a setting changes (`server/hosts/hostworkers.ts releaseQueued`).

A message to a host worker whose session is busy on a turn the launchpad didn't send (Claude Code starts one by
itself when a background task it started ends) waits for that turn to end (`delivery: next-turn`); the launchpad no
longer reports such a worker as stalled with "session not ready (working)" (0.4.14).

### Codex and Antigravity host workers

`spawn_host_worker` with `harness: "codex"` or `"agy"` and a joined machine as `target` (Kriya One 0.4.7, N10) runs
that machine's own Codex CLI or Antigravity CLI, signed in there by its owner, the way the launchpad runs them on its
own host (docs/HARNESSES.md): one turn at a time, the same files, prompt and reading of the events
(`launchpad/server/enginehost.ts` reuses `codexhost.ts` / `agyhost.ts` and `codexproto.ts`). Only where it runs differs:

- `engine` (`host/engine.go`): kriya-host writes the files Kriya sends into the job's state folder (Codex:
  `codex/config.toml` and `codex/AGENTS.md`, its own `CODEX_HOME`; agy: `agy/.gemini/config/mcp_config.json` and the
  rule files of its own HOME; no other names), links the machine's sign-in in (Codex's `auth.json`, moved back if Codex
  refreshed it; agy's HOME links every entry of the real home but its own config, as `agyproto.ts` does), and runs one
  turn in its job supervisor (`jobd`, kind `engine`, so it outlives a restart of kriya-host): `codex exec --json
  --skip-git-repo-check [resume <thread>] -` or `agy --output-format stream-json --input-format stream-json
  --dangerously-skip-permissions [--model …] [--effort …] [--sandbox] [--conversation <id>] --print=`, the prompt on
  stdin, stdout to `turn.jsonl`, stderr to `turn.err`, `turn.exit` last. The worker's MCP token goes in the job's
  environment (`HW_TOKEN` for Codex) or its 0600 `mcp_config.json` (agy); the supervisor's `spec.json` is removed
  once read. Codex's sandbox is `workspace-write` (the folder) and agy's `--sandbox`, unless the brief lifts
  `delete-outside-folder`. The `upa` MCP server's tools run without asking (`default_tools_approval_mode =
  "approve"`): under `workspace-write` Codex otherwise refuses every MCP call ("requires approval, but approval policy
  is never").
- Codex's sandbox on Linux is bubblewrap, which needs unprivileged user namespaces; Ubuntu 24.04 and later block them
  by default (`kernel.apparmor_restrict_unprivileged_userns=1`), and then every command of a sandboxed Codex fails.
  kriya-host checks it with each engine check (`codex sandbox -c sandbox_mode="workspace-write" -- true`: nothing
  else runs) and reports `sandbox: false` with the line bwrap said. **Since 0.4.7 a Codex host worker there runs
  without its sandbox by itself** (`danger-full-access`; the brief's rules still apply): only when the sandbox can't
  start, and its first progress line and its finish report say "running without Codex's sandbox (it can't start on
  this machine)". `harnesses` carries it as a `note`, and Settings → Machines shows "⚠ Codex (no sandbox here)". Its
  owner can give it back the sandbox by allowing user namespaces there (an AppArmor profile for bwrap, or
  `sysctl kernel.apparmor_restrict_unprivileged_userns=0`). The launchpad's own host is checked the same way at each
  Codex spawn (`codexhost.ts` `hostCodexSandbox`, remembered for 10 minutes).
- `enginestate`: Kriya follows the turn every 1.5 s (`turn.jsonl` from an offset, at most 512 KB a call; `turn.exit`;
  the end of `turn.err`); `jobkill` stops it. `get_host_worker` with `screen` renders the last turn's events.
- `engineusage` (`host/engineusage.go`, `{engine: codex | agy}`): how much of Codex's or Antigravity's (Gemini) limits is used and
  when each is new again, for the OS view's "Codex usage" and "Gemini usage" (`server/engineusage.ts`). Only those numbers
  leave the machine. Codex's app-server (`account/rateLimits/read`) and agy's `/usage` answer it: no model turn. Asked after
  a worker's turn there, else when the last reading is an hour old, and only when the engine is not signed in on Kriya's own
  computer. An older Kriya Host doesn't know it: the next machine is asked, or the widget says to update it.
- Readiness (`hostlink.jobReadiness`, and `harnesses` in `list_machines` and Settings → Machines): a kriya-host that
  reports `codex` / `agy` in its `jobs`, the engine found and not reported signed out (host/engines.go). Otherwise it
  is refused at spawn with a plain reason ("Codex on desk is not signed in: its owner runs `codex login` there…",
  "Antigravity is not installed on desk…", "…an older Kriya Host…"). Signed out since its last check: the machine
  refuses the turn itself and the worker stalls with its words.
- A message to a working Codex or Antigravity worker waits for its next turn (`codex exec` and agy's print mode take
  nothing mid-turn), as on the launchpad's host. No attach: `get_host_worker` with `screen`.
- Windows: built, off until it has been tried on a real PC (NAT-HOST4, WIN9). No link is made, so Developer Mode isn't
  needed: the job gets copies of the few files the engine needs (`host/nolinks.go`), and agy finds the job's home through
  `HOME` and `USERPROFILE`. Junctions are no way around it: a program in Kriya's Windows guard can't cross one (error
  448). A sign-in is in the job only while a turn runs; a refreshed one goes back to its place first (also after a turn
  that was cut off), and none is copied when `KRIYA_HOST_HOME` is outside the user's own folder. To try it, start Kriya
  Host with `KRIYA_HOST_WINDOWS_ENGINE_JOBS=1`; Kriya One then offers the two kinds there. Without it kriya-host doesn't
  report them, and Kriya refuses with "Codex host workers don't run on Windows machines yet (…); use Claude Code
  (harness claude) or a task job there". Antigravity has no download from Kriya for Windows: its owner installs it.

### Task jobs

`spawn_host_worker` with `kind: "task"`, `script` and optionally `timeout_s` (default 3600, at most 7 days) on a joined
machine (`target`): the same folder rules (under `/shared`, copied in and back), the same who-may and approval rules
(the script is in the brief the user approves; an agent whose "Ask me before each host worker" is off starts it at
once, like a host worker). `allow`, `extra_dirs`, `model`, `effort` don't apply. Kriya copies the folder in, calls
`task`, polls `jobstate` every 2 s (across a launchpad restart: it is polled again, not restarted), then finishes it
like a worker's `finish`: `done` on exit code 0, else `failed`, with the end of the output; the folder is copied back
first. `stop_host_worker` kills it (the whole process tree), `get_host_worker` with `screen` shows its output,
messages are refused. The script runs as `sh <script>` (Linux, macOS) or
`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <script>.ps1` (Windows, the file UTF-8 with a BOM
and output as UTF-8), with stdin closed, the job's clean environment plus `HW_ID`, `HW_STATE`, `KRIYA_JOB_FOLDER`.
Its output is `~/.kriya-host/jobs/<id>/output.log` (at most 64 MB), its end `exit.json` (code, timedOut, killed).

### Transcript and "How it was done" (0.4.15, JAIL3e)

⋯ → Workers → a host worker has the Transcript and **How it was done** as the agent's own workers do, and the master's
`worker_transcript` / `worker_timeline` / `get_worker({timeline})` take host worker ids. The session (.jsonl) is on the
machine, so Kriya reads it through Kriya Host:

- **Recording** (host/transcript.go): `prepare` records the job's session in `~/.kriya-host/sessions/<job>.json`
  (0600): its session id, its folder, and whether Claude Code runs on a model endpoint (then its config folder is the
  job's own `jobs/<job>/claude-local`, else `~/.claude`). The record is outside the job's state folder (which the job
  can write), and a session is recorded only when its file doesn't exist yet (or it is the one already recorded): a
  session the machine's owner already has is never adopted, whatever session id Kriya sends.
- **`worker.transcript {job, offset, max}`** → `{sessionId, exists, size, offset, next, eof, data, skipped}`: whole
  lines from byte `offset`, at most `max` (default 1 MiB, at most 2 MiB); a line longer than a page is skipped
  (`skipped: 1`); a last line still being written waits for the next call. Only the job id is taken: the path is
  rebuilt from the record and must be exactly `<config>/projects/<folder slug>/<session id>.jsonl`, with the folder
  inside the job root (`..` and symlinks out refused, as for every folder), the session id a UUID, the file a plain
  file with one link, no symlink below the config folder (an endpoint job's `claude-local` itself a link is refused),
  and the file opened the one checked. A job without a record (another Kriya One's: it has its own Kriya Host and
  home; a job of an older Kriya Host; made by hand) is refused. Only Kriya One calls it, over the machine's own
  connection; no `kriya-host` command runs it, and workers' MCP servers (`/hw/mcp`) have no such tool.
- **The server** (server/hosts/hostworkers.ts `transcript()`): pages through it from where its copy ends, checks the
  session id is the worker's, takes the host workers' MCP tokens out, and keeps the copy in
  `_launchpad/host-workers/<id>/transcript.jsonl` (0600, at most 32 MB; removed with the worker's record). A finished
  worker's complete copy is served without asking the machine; an offline machine's last copy is served with a note.
  The agent side (server/hostworkertimeline.ts) redacts it (workertranscript.ts) and summarises it (workertimeline.ts)
  unchanged. Only the agent that owns the host worker gets it (another agent's id: 404).
- **Task jobs** have no session: their timeline is what is recorded (started, the script, the exit and the end of its
  output from the result, finished; while running, the end of `jobstate`'s output). Codex, Antigravity, OpenCode, Pi
  and Qwen Code host workers say their Screen shows what they did.
- **Older Kriya Host:** `hello`'s `info.proto` (absent before 0.4.15) is under 2, or the call answers "unknown call":
  the views say "Update Kriya Host on <machine> to see this" (KH1 brings it up to date).

### Windows

kriya-host runs jobs on Windows 10 1809+ / 11 / Server 2019+ (x64 and arm64), without tmux or WSL:

- **Claude Code jobs** run in a **pseudo-console** (ConPTY), 200×50, owned by a small per-job supervisor
  (`kriya-host jobd <id>`, started detached from the service: its own process group, no window, out of the service's
  job object where Windows allows breakaway), so a restart or upgrade of kriya-host leaves the job running. The job's
  processes are in a Windows job object: stop ends the whole tree. The supervisor feeds the console output through a
  small terminal emulator, so Kriya reads the screen like a tmux pane, and types into it; Kriya drives it with the
  same tmux commands as everywhere (kriya-host emulates has-session, capture-pane, display-message, send-keys,
  load-/set-/paste-buffer, kill-session, set-option on it), so nothing in the turn loop differs. When claude exits the
  session stays (screen kept) until Kriya restarts it, like tmux's `exec bash -l`. The supervisor listens on
  127.0.0.1 (random port) and only answers the random token in the job's state folder (`ctl.json`).
  There is no attach: `get_host_worker` with `screen` shows it.
- `claude` is found on PATH (`claude.exe` from the native installer, or npm's `claude.cmd`, run through cmd.exe), else
  `%USERPROFILE%\.local\bin\claude.exe`. With Git for Windows
  Claude Code has its Bash tool; without it only its PowerShell tool, which a job may use too. The job's environment keeps `CLAUDE_CODE_GIT_BASH_PATH` when set. Signed in = `%USERPROFILE%\.claude\.credentials.json`.
  Without claude, the machine still runs task jobs (`caps.claude.found: false`).
- **Paths:** the job root defaults to `%USERPROFILE%\kriya-jobs`; the job folder there is the same relative path as
  under `/shared`, with backslashes. Root checks are case-insensitive and refuse another drive, UNC paths, `..`,
  symlinks and junctions on the way. Copies keep the bytes as they are (CRLF stays CRLF), work past 260 characters,
  and skip what Windows can't hold: names differing only in case from one already copied (also on macOS), `a:b`
  (streams), `<>:"|?*`, a trailing dot or space, device names (`CON`, `NUL`, `COM1`, …).
- The job's environment: the Windows basics (SystemRoot, USERPROFILE, APPDATA, LOCALAPPDATA, PATH, PATHEXT, TEMP,
  ProgramFiles…, PSModulePath) and nothing else of the service's. The hooks run as `C:/…/kriya-host.exe hook …`,
  unquoted or with quotes inside the word, as both Git Bash and PowerShell read it;
  the permission rules name Windows paths in Claude Code's form (`//c/Users/<u>/.kriya-host/**`).
- **Install:** `install.ps1` (the PowerShell line in Settings → Machines) as the normal user; the logon task
  `KriyaHost` runs `kriya-host run` at logon (`schtasks /Create /SC ONLOGON /RL LIMITED`; on a locked-down PC making a
  logon task may need an administrator once). `kriya-host status` shows `"pty": "conpty"` and the job kinds.
- **GUI automation:** a job runs in the user's session, so a task or a Claude Code job can drive desktop apps (UI
  Automation, e.g. pywinauto) while the user is logged in; CI checks this with Notepad (informational).
- An **older kriya-host** on Windows (no `jobs` in its capabilities) is still refused, for both kinds, with "update
  Kriya Host there"; on Linux and macOS an older one runs Claude Code jobs in tmux as before, but no task jobs.

CI: `.github/workflows/host-windows.yml` (by hand only, docs/CI.md; `npm run ci:local` builds and vets the host for every target): builds windows/amd64
and arm64, runs `go test ./...` on `windows-latest`, and `host/e2e_test.go` with `KRIYA_HOST_E2E=1`: a stub launchpad,
kriya-host join + run, a task job with its folder in and out, an interactive job in ConPTY (the test binary standing
in for Claude Code) driven through the tmux commands and kept across a restart of kriya-host, stop, the logon task
installed and removed; then the GUI smoke from a task job. `KRIYA_HOST_PTY=jobd` makes kriya-host on Linux use the
supervisor instead of tmux (pipes, no terminal): `launchpad/test/hostlink.test.ts` runs the Windows path that way
through a real launchpad.

**Later:** a live mount mode instead of copies (WebDAV for `/shared` on the launchpad, mounted on the machine), so a
long job can share files with the agent while it runs.

## Endpoints

| Route | Auth | What |
|---|---|---|
| `GET /host/install.sh`, `/host/install.ps1` | none | installers with the launchpad's address filled in (from `X-Forwarded-Host`/`-Proto`) |
| `GET /host/bin/kriya-host-<os>-<arch>[.exe]` | none | the binaries (`launchpad/host-dist/`, `LP_HOST_DIST`) |
| `POST /host/join` `{code, name?, info}` | join code (10 tries a minute per address) | `{machine: {id, label}, key}` |
| `GET /host/connect` (WebSocket) | machine key | the link |
| `GET`/`PUT /host/files/<ticket>` | machine key + one-time ticket of that machine | a job folder as tar |
| `GET /api/host-machines`, `POST /api/host-machines/join-codes`, `PATCH`/`DELETE /api/host-machines/<id>`, `POST /api/host-machines/<id>/revoke` | owner/admin | Settings → Machines |

Messages on the socket are JSON text frames: machine → Kriya `{t:"hello", info, caps}`, `{t:"caps", caps}` (30 s),
`{t:"result", id, ok, result|error}`; Kriya → machine `{t:"call", id, op, args}`, `{t:"revoked"}`. Both sides ping.
kriya-host reconnects with backoff (1 s doubling to a minute, with jitter). A 401 on connect or close code 4401 means
revoked.

## Secure addresses (tailscale serve, batch 9 item 62)

A launchpad in a container runs with `LP_TAILSCALE=0` and `LP_HTTPS_HOST=<machine>.<tailnet>.ts.net`: it has no
tailscale CLI, so each agent's HTTPS twins (its panel P → P+10000, its canvas origin P+100 → P+100+10000) are served
by the machine. The Kriya Host joined from that machine does it (`launchpad/server/hostserve.ts` → the `tsserve`
call, `host/tsserve.go`), as the machine's user, when an agent starts; and removes them when the agent is deleted.

- **Which machine:** `LP_HOST_SERVE=<machine id>`, or by default the one joined machine whose host name is
  `LP_HTTPS_HOST`'s first label. `LP_HOST_SERVE=off` turns it off.
- **What the machine allows** (its own check, whatever the launchpad asks): only
  `tailscale serve --bg --https=<P+10000> http://127.0.0.1:<P>`, the matching `tailscale serve --https=<P+10000> off`,
  and `tailscale serve status --json`; P an agent port (8810–8849, 8910–8949; `KRIYA_HOST_SERVE_PORTS` on the
  machine to change them, `KRIYA_HOST_SERVE=0` to refuse every call; `KRIYA_HOST_TAILSCALE`: the CLI's path when it
  isn't on PATH). "on" never replaces another target on that
  HTTPS port; "off" only removes the mapping to `http://127.0.0.1:<P>`. No `--yes`, no sudo: tailscale must let the
  user change serve (`sudo tailscale set --operator=$USER`, once).
- **When it can't** (no such machine, offline, an older kriya-host, tailscale refused), the agent still starts, and
  the launchpad home shows owners and admins **Secure address missing**: each twin, whether it is served and answers
  over HTTPS, the exact commands to run there (Copy commands), Add them (asks the Kriya Host again) and Check again
  (`GET /api/secure-address`, `POST /api/secure-address/<agent>`). Every add and remove is audited (`host.serve.on`,
  `host.serve.off`).

## Building kriya-host

`host/` is a small Go program with no dependencies (a minimal WebSocket client on net/http, archive/tar).
`host/build.sh` builds linux/darwin/windows × amd64/arm64 into `launchpad/host-dist/` with a local Go, or the
`golang` image through Docker; the launchpad image builds them in its own stage (`launchpad/Dockerfile`). Go unit
tests: `cd host && go test ./...` (or `docker run --rm -v "$PWD/host":/src -w /src golang:1.26-alpine go test ./...`).
The launchpad side: `launchpad/test/tar.test.ts`, `launchpad/test/hostlink-readiness.test.ts` and
`launchpad/test/hostlink.test.ts` (a real launchpad in container mode, the real binary joining with a throwaway HOME, a
job run by the fake claude, the folder in and back, revoke; a second machine without tmux running a Claude Code job
in the supervisor and task jobs). End to end with a stub launchpad, on any OS: `KRIYA_HOST_E2E=1 go test -run TestE2E`.

## Phone bridge

A joined Linux/macOS/Windows machine on the same Wi-Fi as the user's Android phone can also run the **phone bridge**
(`kriya-host phone-bridge`, its own user service `kriya-phone-bridge.service`): the agent drives the user's phone over
Android's Wireless debugging, live, like the Kriya app's agent mode. Settings → Machines → *Set up phone bridge* (or
`kriya-host phone-bridge install --token upad_…` on the machine); status in the machine's card. Kriya's call for it is
`phonebridge` (status / install / uninstall / restart); the bridge itself connects outward to `/api/device/phone-link`.
Everything else: docs/PHONE-LINK.md section 9.

## Desktop control

A joined Linux machine with a desktop (the user's desk PC, GNOME on Wayland) can let the owner's agents drive it
(Kriya item 79): `kriya-host desktop enable` on the machine (its user only), then the built-in `desktop` tool reads
the window in front (AT-SPI) and clicks, types and presses keys through the RemoteDesktop portal (granted once) or
ydotool. Kriya's call for it is `desktop`; its state rides in the caps (`desktop`). Everything else:
docs/DESKTOP-CONTROL.md.

## Launchpad autoheal

On the machine that runs the launchpad in Docker, `kriya-host run` also watches it (batch 22 item 89, `host/lpheal.go`).
Docker's `restart: unless-stopped` covers a crash and a reboot, not a container that is still "running" but no longer
answers. kriya-host polls `http://127.0.0.1:8800/healthz` every 15 s (5 s timeout); after 4 failures in a row
(about a minute) it runs `docker compose up -d --no-build --force-recreate launchpad` in the install folder (the
container's compose labels say which), under a 2-minute timeout; if that hangs or fails, `docker rm -f
kriya-launchpad` and `docker compose up -d --no-build launchpad`. At most 3 heals an hour: after that it alerts once
and leaves it alone until the hour has passed.

- **Never on purpose stops:** only a container Docker reports as running (and not still starting) counts.
  `docker compose stop` / `down`, `docker pause` and a stopped Docker daemon are left alone, and so is the launchpad
  while `install.sh` / `update.sh` work (they write `.kriya-maintenance` in the install folder; ignored once it is
  over 2 hours old).
- **Log and notice:** every step goes to `~/.kriya-host/launchpad-heal/heal.log`; when the launchpad answers again the
  machine's desktop gets a notification (notify-send), and Settings → Machines shows the state, the heals this hour
  and the log's last lines (caps `launchpadHeal`).
- **Commands:** `kriya-host launchpad status` (the container, /healthz, the log), `kriya-host launchpad heal` (now, by
  hand, past the hourly cap), `kriya-host launchpad off` / `on` (config.json `"launchpadHeal": {"off": true}`; also
  `KRIYA_HOST_LAUNCHPAD_HEAL=off`). Other settings in `launchpadHeal`: `dir`, `container`, `service`, `url`.

The jobs' tmux server also gets the Claude token file's token (`CLAUDE_CODE_OAUTH_TOKEN`) in its global environment
as it starts, and a running server that lacks it gets it through `tmux source-file` of a private file (never a
command line): a reboot no longer leaves new host workers on "Login reached its time limit".
