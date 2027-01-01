# Developer terminal (⋯ → Terminal)

0.4.17 (DEVTERM). A real shell in your Kriya One, for people who want one: install command-line tools, sign in to
`gh`, `gcloud` or `aws`, look around, edit files. It is **not** limited by the [command jail](COMMAND-JAIL.md) that
checks every command the assistant runs.

⋯ → **Agent console** (called "Terminal" before 0.4.17) is something else: a read-only view of the assistant's own
session, to watch what it is doing.

## Opening it

⋯ → **Terminal**. The first time, one screen says what it means:

> This shell is not limited: anything you run can change or break this Kriya One; your vault and sign-ins are still
> yours to protect.

**Open terminal** opens it (and that screen doesn't show again); **Cancel** goes back. Settings → Code & files →
Developer terminal → **Show it again** brings the warning back.

The session stays open while you look at other views. **End session** ends it; so do closing the tab and 30 minutes
in which nothing is typed and nothing is printed (`UPA_DEVTERM_IDLE_MIN` in the server's environment changes that).

## Who can open it

Only you, in your own browser, on the panel itself:

- Settings → Code & files → **Developer terminal**: on by default. Off, the ⋯ menu has no Terminal and any open one
  is closed. It is not one of the settings the assistant can read or change (`settings_change` doesn't know it).
- The WebSocket (`GET /api/devterm/ws`) needs all of: the panel's sign-in cookie, a panel token (a page the browser
  navigated to gets one; a canvas page, a tool app, a `fetch()` or a page framed by one of them never does), the
  panel's own `Origin` (a canvas page or tool app is another origin), the panel's port, and the warning seen.
- Anything that carries a token is refused before the rest is looked at: the assistant's and every worker's session
  token (bearer, `?token=` or a `upa.token.…` subprotocol), a tool's or a device's token. A canvas page's own token
  (`/_c/<token>/…`) doesn't reach it on either port.
- The assistant's own web browser can't open it either: it reaches the panel over plain http, where Chromium sends no
  `Sec-Fetch-*` headers, so the panel page never gets a token there (the same rule as Settings, `panelauth.ts`).
- At most 4 at once.

Every open and close is a line in the audit log (`state/guard-audit.jsonl`, kind `terminal`: "developer terminal
opened" / "developer terminal closed" with the reason), and so are refusals (at most 10 a minute).

## What runs, as whom

`bash` on a pseudo-terminal (`bin/kriya-devterm-pty`), as **the assistant's own user (`agent`)**, in its home
(`/home/agent`), with the same cleaned environment the assistant's sessions get (none of the server's secrets). Its
start-up file is `bin/kriya-devterm.bashrc` (it reads your `~/.bashrc` too). The screen is xterm.js, the copy the
image's VS Code uses for its own terminal.

**Not root, and no general sudo.** Why:

- `sudo` rules belong to a user, and the terminal's user is the assistant's: a "passwordless sudo" for the terminal
  would be one for the assistant's sessions too, and root in the container reads the server's secrets (the sign-in
  key, the vault key). A root shell of its own would keep that out of the assistant's reach, but tools and sign-ins
  made there would be root's, in a home that isn't kept, and of no use to the assistant.
- What the terminal can do, the assistant's user could already do outside the jail; the terminal adds no privilege, so
  there is nothing new for anything else to take over.

**apt works**: `apt install <name>` (or `sudo apt install`, `apt-get install`) runs `sudo upa-install apt <name>`, the
one root command this user has always had. It installs the Ubuntu package, remembers it in
`/agent/.provision/apt.txt` (with its `.deb` files) and installs it again on every start, so it is still there after an
update. `apt update` isn't needed (the installer refreshes the lists itself); `apt search`, `show`, `list` and
`policy` work as usual; removing a package isn't offered (`sudo upa-install list` shows what was added). Other `sudo`
commands say plainly that there is no root here.

What that doesn't cover: packages from other apt repositories (add-apt-repository, a vendor's `.deb`). Install those
tools the user-level way (below), or ask for them in the image.

## Your tools and sign-ins

| What | How | Kept after an update? |
|---|---|---|
| Ubuntu packages | `apt install <name>` | yes: installed again on every start (`/agent/.provision`) |
| Python packages | `pip install --user <pkg>` | yes: `~/.packages` (in `/home/agent`, a volume) |
| npm CLIs | `npm install -g <pkg>` | yes: `~/.packages` |
| gcloud (in the container; on your own computer use Settings → Sign-ins → Google Cloud CLI, [GOOGLE-CLOUD.md](GOOGLE-CLOUD.md)) | the tar.gz from Google, unpacked in `~/.packages/google-cloud-sdk`, `install.sh --path-update false`, then `ln -s ../google-cloud-sdk/bin/gcloud ~/.packages/bin/` | yes |
| AWS CLI v2 | `./aws/install -i ~/.packages/aws-cli -b ~/.packages/bin` (from Amazon's zip) | yes |
| GitHub CLI | already in the image: `gh auth login` | the sign-in: yes (`~/.config/gh`) |
| Files you edit | anywhere you can write | in `/agent`, `/home/agent`, `/shared`: yes; anywhere else: no |

The volumes are `/agent` (the assistant's data), `/home/agent` (sign-ins and tools) and `/shared`. Anything written
anywhere else in the container (`/usr`, `/opt`, `/etc`, `/tmp`) is gone when Kriya One is updated, except the apt
packages, which are installed again.

**Sign-ins stay yours.** The command jail hides `~/.config/gh`, `~/.config/gcloud`, `~/.aws`, `~/.docker`, `~/.kube`
and the like from every command the assistant runs, so what you sign in to here is not used by the assistant. To let
it use GitHub, give it a token in Settings → Security & logins → Secrets (`GH_TOKEN`, "Commands may use this").

**What the assistant can install without this terminal.** Its commands may write everything but a protected set
(SB1): `pip install --user` and `npm install -g` go to `~/.packages` (first on its PATH), and user-level tarballs
(gcloud, the AWS CLI) can be unpacked into `~/.packages` with their commands linked into `~/.packages/bin`. All of
that is kept after updates. It can't run `sudo upa-install apt` from a jailed command (no_new_privs): Ubuntu packages
are for you to add, here.

## Docker

The Kriya One image has no Docker socket and no `docker` command. Connecting one means starting the container with
the host's socket (`-v /var/run/docker.sock:/var/run/docker.sock`) and giving the `agent` user access to it (its
group), then `apt install docker.io` (the client) here. Think twice: whoever can use that socket is root on your
computer, and the socket would be the assistant's user's too, not only this terminal's. Settings → Code & files →
Developer terminal says whether a socket is connected.

## Be careful with

- The terminal runs as the assistant's user: a program you run from a folder the assistant can write
  (`~/.packages/bin`, a workspace) is one the assistant could have changed. Tools that hold sign-ins are safest from
  apt (root's files, which it can't change).
- `rm -rf` in `/agent` deletes the assistant's memory, canvas and tools for good; the server's own state (`state/`,
  `.one/`) is the server user's and can't be changed from here.
