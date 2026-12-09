# Installing Kriya One

**Your AI team, run from one desk.** Tell it what you need, the way you'd tell a colleague, or let it run on a
schedule while you're away. Kriya One hands the work to a team of AI helpers, keeps an eye on them, and brings it
back for your OK.

Kriya One is one Kriya assistant in one container: the chat and canvas panel, Claude Code (on your own sign-in, or on
a local model with no account at all: [below](#a-local-model-no-cloud-account)), the
tools (browser, file downloader, file search, music player…), workers, automations, approvals and memory. You
open it in the browser at **http://localhost:8810**, and its first run sets everything up.

| | |
|---|---|
| Image | `ghcr.io/trueskillacademy/kriya-one` (linux/amd64 + linux/arm64, about 1 GB compressed, no speech models inside) |
| Ports | the panel on 8810 (container 7800); its canvas origin on 8910 (container 7900; always the panel's port + 100) |
| Data | `~/Kriya/<name>/data` → `/agent` (the assistant), `~/Kriya/<name>/home` → `/home/agent` (the engines' logins, installed tools), `~/Kriya/<name>/shared` → `/shared` (its own; before 0.4.2 the common `~/Kriya/shared`) |
| Needs | Docker (Docker Desktop, Docker Engine, OrbStack, Colima) or Podman, or nothing: the script sets an engine up (below); 3–4 GB RAM per assistant |

## 1. The install script

**Linux, macOS, Windows with WSL2** (POSIX sh):

```sh
curl -fsSL https://getkriya.in/install.sh | sh
curl -fsSL https://getkriya.in/install.sh | sh -s -- --yes --memory 6g --share ~/Documents:docs:ro    # with options
```

**Windows** (PowerShell 5.1 or 7, Docker Desktop with the WSL2 backend; no administrator needed):

```powershell
irm https://getkriya.in/install.ps1 | iex
& ([scriptblock]::Create((irm https://getkriya.in/install.ps1))) -Yes -Memory 6g -Share 'C:\Users\me\Documents:docs:ro'
```

The downloads come from the Kriya portal (`https://getkriya.in`, also at `https://getkriya.in`: install.sh, install.ps1, reach.sh and their
`SHA256SUMS`). `KRIYA_ONE_DOWNLOAD=<url>` points the script at
a mirror or a local copy.

**Download, check, run** (the same, with the checksums each release publishes next to the scripts):

```sh
curl -fsSLO https://getkriya.in/install.sh \
  && curl -fsSLO https://getkriya.in/SHA256SUMS \
  && sha256sum -c --ignore-missing SHA256SUMS && sh install.sh          # macOS: shasum -a 256 -c --ignore-missing
```
```powershell
# Windows: compare (Get-FileHash install.ps1).Hash with its line in SHA256SUMS, then: powershell -ExecutionPolicy Bypass -File install.ps1
```

The script checks for Docker or Podman and says how to install one if neither is there (it never runs `sudo`: it
prints the command). Then it asks, with the default in brackets (Enter keeps it):

| Question | Option (sh / PowerShell) | Default |
|---|---|---|
| Name | `--name` / `-Name` | `assistant` (container `kriya-one-<name>`, data `~/Kriya/<name>`) |
| Port | `--port` / `-Port` | 8810 (the canvas: port + 100), or the first free pair after it (sh) |
| Memory limit | `--memory` / `-Memory` | half the machine's (or Docker Desktop's) memory, 3g to 8g; `--memory-swap` the same; `none`: no limit (sh) |
| CPU limit | `--cpus` / `-Cpus` | all |
| Where the data lives | `--data` / `-Data` (or `KRIYA_DIR`) | `~/Kriya` |
| Disk soft cap | `--disk` / `-Disk` | 50 GB (it shows the free space there); a warning, **not enforced** |
| Folders to share | `--share PATH[:NAME][:ro]` (repeat) / `-Share a,b` | none |
| Network mode (Linux only) | `--network bridge\|host` / `-Network` | `bridge` (see [NETWORK.md](NETWORK.md)); sh: its own bridge network `kriya-one-<name>` |
| App name, icon dot (sh) | `--display-name TEXT`, `--accent '#rrggbb'` (`--brand`) | the name capitalised (none for `assistant`), a colour from the name |
| Public address (sh) | `--public-url URL` | the HTTPS one, once set up |

Also `--image`, `--bind ADDRESS` (default `127.0.0.1`), `--https tailscale|local[:ADDRESS]`, `--model-url URL` and
`--model NAME` / `-ModelUrl` and `-Model` (a local model for the engine: [below](#a-local-model-no-cloud-account)), `--no-open`, `--no-shortcut` (`-NoShortcut`: [the shortcut](#1-the-install-script)), and
`--yes` (or `KRIYA_ONE_YES=1`): no questions, the defaults and the options given. Under `curl | sh` the questions come
from the terminal (`/dev/tty`); with no terminal it takes the defaults.

- **Folders to share**: each is mounted at `/shared/<name>` (read-only with `:ro`) and added to the assistant's file
  roots. It refuses `/` (or a whole drive), your home folder itself, the data folder and anything that holds it, and
  folders that aren't there.
- **The disk cap** is a soft one: Docker can't cap a folder. Kriya One adds up its data and home folders once a day
  (Settings → Devices → Network → Check now) and warns in the settings and the inbox above 90 % of it, or when the
  disk has under 2 GB free. Nothing is deleted.
- **The answers** are kept in `~/Kriya/<name>/kriya-one.env` (mode 0600; on Windows only you can read it).
- **The image**: pulled by tag, then its digest is printed. `KRIYA_ONE_VERIFY=1` checks its signature with
  [cosign](https://docs.sigstore.dev/) (keyless, the release workflow's identity). Releases aren't signed yet, so it
  is off by default.
- **The app**: Kriya One's web UI installs as an app (a PWA: web app manifest + service worker, Kriya One only). The
  script ends by saying so: open `http://localhost:8810` in Chrome or Edge and click **Install** in the address bar;
  Safari: File → **Add to Dock**. Phones (Android, iPhone): open the address and **Add to Home Screen**; a phone needs
  Kriya One over HTTPS first (Tailscale serve or your own domain: Settings → Devices → Open Kriya from other devices, [NETWORK.md](NETWORK.md)).
  Kriya One Desktop is retired: `--desktop` / `--no-desktop` (`-Desktop` / `-NoDesktop`) are accepted and ignored.
  **Asked once in the app**: the first time the chat opens after the setup, a short dialog invites you to install it,
  with a picture of where it will appear on that device (the Windows Start menu and taskbar, the Mac's Dock, a Linux
  app grid, the ChromeOS shelf, a phone's home screen) and one **Install the app** button where the browser can be
  asked (Chrome, Edge); Safari, Firefox and phones get the few steps for that browser. Closing it in any way is kept
  per user, so it never asks again; **⋯ → Install as app** opens it any time. It doesn't show in the installed app.
- **The shortcut** (0.4.7): the install leaves a shortcut, **Kriya One** (another instance: **Kriya One (Therapist)**),
  on the desktop and in the app list that opens this instance's address, for when the tab was closed. Linux:
  `kriya-one-<name>.desktop` in `~/.local/share/applications` and on the Desktop (when there is a Desktop folder);
  macOS: a small app in `~/Applications/Kriya` and on the Desktop; Windows: a shortcut on the Desktop and in the Start
  menu (Kriya). It runs a tiny launcher (`~/.config/kriya-one/launchers/<name>`) that asks Kriya One first: once the
  app is installed from this machine's browser (the app tells Kriya One when it opens), it opens the installed app and
  removes its own desktop copy (the app has its own icon now); it never removes anything while the app isn't
  installed. A stopped Kriya One is started first; while the setup is pending it opens the setup link with its code.
  `kriya-one update` / `config` keep it up to date (a new port), `kriya-one uninstall` removes it. `--no-shortcut`
  (`-NoShortcut`, or `KRIYA_ONE_NO_SHORTCUT=1`) makes none, and is remembered.
- **More room in the installed app: hide the title bar** (recommended). Chrome and Edge on Windows, macOS and Linux
  show a chevron (⌃, "Hide title bar") in the title bar of an installed app whose manifest lists
  `window-controls-overlay` (Kriya One's does). Click it once and the header takes the title bar's place: it keeps
  clear of the window's own buttons (left on macOS, right on Windows and Linux), its empty space drags the window, and
  the browser remembers the choice. A page can't press it itself, so the installed app shows a one-time tip ("Tip:
  click ⌃ in the title bar to hide it and give Kriya more room") while the title bar is shown; × dismisses it.
  Full screen is separate: the header's full-screen button (F11, Esc leaves), and **Settings → Devices → This device →
  Open full screen** (off by default; on, the first click, tap or key goes full screen).
- The whole script is functions called on its last line, so a download cut short runs nothing.

Running it again starts the existing container. To change its options: `kriya-one config` (below).

### No Docker yet: the script sets up an engine

**First, the requirements** (0.4.11). Before an install changes anything it prints what this machine needs and what is
here (`install.sh --check` prints only this list and exits, changing nothing), e.g. on Linux:

```
What Kriya One needs on this machine, and what is here:
  Container engine:              Docker is installed, but you can't use it (you're not in the docker group): Kriya One sets up rootless Docker in /home/you/Kriya/engine (runs as you)
  newuidmap, newgidmap (uidmap): missing (admin step: install uidmap)
  iptables (container networking): here
  subordinate IDs (/etc/subuid): here for you
  user namespaces:               blocked by AppArmor (admin step: allow them for Kriya One's rootlesskit only)
  Docker group:                  you're not in it (not needed: Kriya One runs its own engine as you)
  memory/CPU limits:             not enforced by a rootless engine here (it runs anyway; docs: cgroup delegation)
  systemd user session:          yes: the engine is a user service
  Admin steps:                   2 (written to a script you see first, below)
```

An engine that works (Docker Desktop, OrbStack, Colima, Docker Engine you can use, Podman) is always used as it is.
Otherwise Kriya One sets up **its own, in `~/Kriya/engine`, running as you**. `--no-engine-setup` /
`-NoEngineSetup` (or `KRIYA_ONE_NO_ENGINE_SETUP=1`) stops with the "needs Docker" hint instead.

- **macOS** (0.4.11): **no Homebrew, no sudo, no question, ever.** Docker Desktop or OrbStack installed but not
  running is opened and waited for (up to 90 s, `KRIYA_ONE_DESKTOP_WAIT`); when it doesn't come up, the installer says
  so and only then sets up its own engine. Otherwise it says *"Docker isn't installed, so Kriya One is installing Colima (a
  free Docker equivalent that runs as you, no admin password needed) into ~/Kriya/engine…"* and goes on. See
  [macOS: Kriya One's own engine](#macos-kriya-ones-own-engine-no-homebrew-no-sudo) below.
- **Linux and WSL** (0.4.11): see [Linux: rootless Docker, and the admin steps](#linux-rootless-docker-and-the-admin-steps)
  below. With nothing missing it needs no sudo at all. When the machine lacks something only root can add, the
  installer writes those steps to `~/Kriya/setup-as-admin.sh`, shows it, and you choose who runs it.
- **Windows** (install.ps1, 0.4.12: as install.cmd): the requirements list first (`-Check` / `--check`: only the list:
  container engine, WSL, Docker Desktop not needed, admin steps). WSL off is the one administrator step: it writes
  `%LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd` (install.cmd's file, word for word), shows it, then **a.** you or your IT
  run it as administrator and run the installer again (the default; `-Yes`: stop with the path, exit 3), or **b.**
  `-WithAdmin` (`--with-admin`; or `b` at the question): one UAC prompt for just that file; when Windows needs a
  restart it says so (exit 3), else it goes on. With WSL on and no Linux distro yet: Ubuntu for your Windows user
  (`wsl.exe --install -d Ubuntu`, no admin; it asks you to choose a Linux user name and password, so `-Yes` stops with
  that line, exit 3). **0.4.14 (WIN4):** with a distro, install.ps1 does what install.cmd does: it downloads
  `install.sh` (checked against `SHA256SUMS`) and runs it inside your default WSL distro **as your own Linux user**, with
  your options in install.sh's spelling (Windows folders as `/mnt/c/...`); install.sh uses the Docker there that you can
  use, else sets up [rootless Docker](#linux-rootless-docker-and-the-admin-steps) in `~/Kriya/engine`. Nothing runs as
  root in WSL, and get.docker.com is not used. Manage that install from inside the distro (`kriya-one ...`).
  **0.4.15:** install.cmd passes the distro's name to `wsl.exe -d` without quotes (WSL 3.0.5 took `-d "Ubuntu"`'s
  quotes as part of the name and found no distro), after checking it has only a distro name's characters; it finds
  the distro from inside it, else in the registry (`HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss`), else
  `wsl -l -q`. **A Docker with Windows containers** (Docker Desktop switched to them, or Windows Server's Docker
  Engine) can't run Kriya One (a Linux container): install.ps1 and install.cmd say so and how to switch Docker Desktop
  to Linux containers, or `-Wsl` (`install.cmd --wsl`): Kriya One's own Docker inside your WSL Linux instead.
  **Upgrade from 0.4.12/0.4.13:** an install made then with Docker Engine as root in WSL Ubuntu
  (`KRIYA_ONE_ENGINE=wsl` in its options file; data in `\\wsl$\Ubuntu\root\Kriya\<name>`) keeps that engine:
  `-Upgrade`, `-Rollback`, `-Uninstall` and the same install command again still use `wsl -d Ubuntu -u root docker`.
  WSL forwards `localhost:8810` to Windows. Known gap: WSL may stop the distro when no WSL window is open, so after a
  restart run the command again (or open the distro) to start Kriya One.

### Linux: rootless Docker, and the admin steps

On Linux (and inside WSL) without an engine you can use, Kriya One sets up **rootless Docker** in `~/Kriya/engine`:
Docker's static binaries and its rootless extras (rootlesskit, dockerd-rootless.sh), `docker-<v>.tgz` and
`docker-rootless-extras-<v>.tgz` from `download.docker.com/linux/static/stable/{x86_64,aarch64}/`, each checked
against the sha256 pinned in install.sh (`DOCKER_LINUX_*`, `DOCKER_EXTRAS_*`; `KRIYA_ONE_DOCKER_LINUX_URL` for a mirror).
The daemon runs as you: its data in `~/Kriya/engine/docker`, its socket `~/Kriya/engine/run/docker.sock` (the
`DOCKER_HOST` of the installer, `kriya-one` and the shortcuts; `. ~/Kriya/engine/env.sh` for your own terminal). It is
a systemd user service, `kriya-one-docker`, when you have a user session (`systemctl --user`), else a background
process; either way `kriya-one start` starts it again after a restart. (A user service stops when you log out unless
you turn on lingering yourself: `loginctl enable-linger`.)

Rootless Docker needs four things from the machine, which only root can add. The requirements list says which are
missing; with none missing, nothing needs sudo:

| Needed | What the admin step does (only when missing) |
|---|---|
| `newuidmap`, `newgidmap` | installs the distribution's package (`uidmap` on Debian/Ubuntu, `shadow-utils` on Fedora/RHEL, `shadow` elsewhere) |
| `iptables` (0.4.15) | installs the distribution's `iptables` package. Docker's bridge network needs it, rootless too: without it the daemon stops with *"failed to create NAT chain DOCKER: iptables not found"*. WSL's default Ubuntu (26.04) doesn't have it. Docker's own rootless setup tool (`dockerd-rootless-setuptool.sh`) asks for it the same way (`apt-get install -y iptables`); its `--skip-iptables` (dockerd `--iptables=false`) would leave containers without outbound NAT, so Kriya One doesn't use that |
| 65536 subordinate user and group IDs for you | appends `you:<start>:65536` to `/etc/subuid` and `/etc/subgid`, after every range already given out |
| unprivileged user namespaces | Debian's `kernel.unprivileged_userns_clone=1` or `user.max_user_namespaces`, now and in `/etc/sysctl.d/90-kriya-one.conf`; Ubuntu 23.10+'s AppArmor restriction: a profile `/etc/apparmor.d/kriya-one-rootlesskit` that allows them for Kriya One's own `~/Kriya/engine/bin/rootlesskit` only (Docker's rootless guide does the same for its own) |

The missing steps are written to **`~/Kriya/setup-as-admin.sh`**: commented, one step per line, each checking first
(safe to run twice), for your user only, no passwords or keys. Then you choose:

- **a) Do it yourself** (the default): read it, then in another terminal `sudo sh ~/Kriya/setup-as-admin.sh` (or hand
  it to whoever administers the machine). The installer waits ("Press Enter once it has run"), checks again and goes on
  **without sudo**. With `--yes` or no terminal it stops there (exit code 3) with the path: run it, then the installer
  again.
- **b) Let this installer do it now** (`--with-sudo` without a terminal): it prints the whole script, asks, then runs
  exactly that with `sudo sh` (your password), checks again and goes on without sudo.

The installer never runs sudo for anything else, and never without showing it first. Memory and CPU limits need cgroup
v2 delegation for a rootless engine; where it isn't on, the container runs without them (the list says so; turning it
on is an admin's choice: Docker's rootless guide, "Limiting resources"). `--network host` with this engine is
rootlesskit's network, not the machine's. `kriya-one uninstall` offers to remove the engine (`rootlesskit rm -rf` for
the files its containers made). When the engine doesn't start, the installer quotes the daemon's own reason (its
"failed to start daemon" line), names its log, `~/Kriya/engine/dockerd.log` (with the user service: the journal's last
lines, copied there), and prints the line that removes what it set up (a failed first install has no `kriya-one`
command yet): `systemctl --user disable --now kriya-one-docker; rm -f ~/.config/systemd/user/kriya-one-docker.service;
~/Kriya/engine/bin/rootlesskit rm -rf ~/Kriya/engine/docker; rm -rf ~/Kriya/engine`. A real-machine test plan: [LINUX-TEST.md](LINUX-TEST.md).

### macOS: Kriya One's own engine (no Homebrew, no sudo)

What the installer does on a Mac without a working Docker, all as you, in your own folder, without a question:

1. **Downloads three pinned releases** for your Mac's processor (Apple silicon or Intel) and checks each against the
   sha256 pinned in `install.sh` (the projects' own published checksums); a mismatch is refused and nothing is put in
   place:

   | What | From | Licence |
   |---|---|---|
   | [Colima](https://github.com/abiosoft/colima) (`colima-Darwin-arm64` / `-x86_64`) | GitHub release, checked against its `.sha256sum` | MIT |
   | [Lima](https://github.com/lima-vm/lima) (`lima-<v>-Darwin-arm64.tar.gz` / `-x86_64`: `limactl` and its guest agent) | GitHub release, checked against `SHA256SUMS` | Apache-2.0 |
   | the docker CLI (`docker-cli_<v>.tgz`, static) | `download.docker.com/mac/static/stable/{aarch64,x86_64}/`, checked against its `.sha256` | Apache-2.0 |

   The versions and checksums are in one place, the top of `install.sh` (`COLIMA_VERSION`, `LIMA_VERSION`,
   `DOCKER_CLI_VERSION` and a `*_SHA256_ARM64` / `*_SHA256_X86_64` for each), bumped per release with
   `node scripts/engine-pins.mjs` (docs/RELEASING.md). `KRIYA_ONE_COLIMA_URL`, `KRIYA_ONE_LIMA_URL` and
   `KRIYA_ONE_DOCKER_CLI_URL` point at a mirror; the pinned checksums still decide what is accepted.
2. **Puts them in `~/Kriya/engine`**: `bin/` (colima, limactl, docker), `libexec/` and `share/` (Lima's), `colima/`
   (Colima's home: its VM and the docker socket; made before Colima first starts, because Colima uses `COLIMA_HOME`
   only when that folder exists and otherwise falls back to `~/.colima`), `colima.where` (where its Colima and
   socket are), `VERSIONS` and `env.sh`.
3. **Starts Colima** with Apple's Virtualization (`colima start --vm-type vz --runtime docker`; macOS 13 or newer, Apple
   silicon or Intel), sized from your answers: memory limit + 2 GB, the CPU limit (all: the Mac's), disk cap + 20 GB.
   Its first start downloads Colima's Linux image (a few minutes). On macOS 12 it uses QEMU only when QEMU is
   installed already; otherwise it stops and says to update macOS or install Docker Desktop / OrbStack.
4. **Asks Colima where its Docker is** and uses that: `colima status --json` (`docker_socket`), else the text of
   `colima status` ("docker socket: …", older Colima), else the usual places. It waits up to 120 s on the first start
   (a line every 15 s); if Docker doesn't answer, the message names the socket Colima reports and the fix. The real
   `COLIMA_HOME` and socket go into `~/Kriya/engine/colima.where` and `env.sh`; normally
   `COLIMA_HOME=~/Kriya/engine/colima`, `DOCKER_HOST=unix://~/Kriya/engine/colima/default/docker.sock` (expanded).
   The `kriya-one` command and the shortcuts' launchers do the same, so `start`, `stop`, `logs`, `update`, `config`,
   `--upgrade` and `uninstall` find it; after the Mac restarts, `kriya-one start` (or the Kriya One shortcut) starts
   Colima again first.

   **Macs set up by 0.4.14**: 0.4.14 didn't make `~/Kriya/engine/colima`, so Colima put its VM and socket in
   `~/.colima` (and the install stopped with "Colima is running but docker can't reach it"). 0.4.15 finds that VM
   there and keeps using it (it makes no second one), with or without the hand-made
   `~/Kriya/engine/colima/default/docker.sock` symlink. A `~/.colima` that was there before Kriya One's engine is never
   deleted by `kriya-one uninstall`; one that 0.4.14 made can be.

Your shell startup files are never changed. To use `docker` and `colima` in your own Terminal, the installer prints:
`. ~/Kriya/engine/env.sh` (add that line to `~/.zshrc` yourself to keep it). Nothing on the Mac needs an
administrator: whatever would (e.g. `colima start --network-address`, which needs socket_vmnet) is not used; if a step
fails it stops with a message rather than asking for a password. `kriya-one uninstall` offers, once no Kriya One
container is left in it, to remove `~/Kriya/engine` (Colima's VM and everything in it; default no; with `--yes` or no
terminal it stays and the command to remove it is printed: `. ~/Kriya/engine/env.sh && colima delete --force --data && rm -rf
~/Kriya/engine`; when its Colima is a `~/.colima` the user had first, only `rm -rf ~/Kriya/engine`). **0.4.15
(MACF1):** answered y, the engine's own colima deletes the VM **with its container data** (`--data`: Colima 0.10 keeps
`_lima/_disks` without it) before `~/Kriya/engine` goes; a `~/.colima` that Kriya One made (0.4.14; `colima.where` says
`owner=kriya-one`) goes too, and it says how much each freed. The printed command then also has `rm -rf ~/.colima`.
`kriya-one uninstall --purge` asks before deleting the data folder; with no terminal, `--purge --yes` is the way (it
deletes the data and leaves the engine, with the command above). `--name engine` is refused for a new install (that folder is the engine's).

Gatekeeper: files downloaded with `curl` don't get the quarantine attribute, so macOS doesn't block them. Colima's and
Lima's release binaries are not notarised by Apple; signed, notarised builds (or our own signed bundle) would be better
later. The binaries are not part of the container image: they are downloaded on your Mac, under their own licences
(THIRD_PARTY_LICENSES.md). A real-Mac test plan: [MAC-TEST.md](MAC-TEST.md).

### Windows without PowerShell: install.cmd

`install.cmd` is a small cmd.exe starter, next to install.ps1 (which keeps working where PowerShell is). It takes the
install.sh options (`install.cmd --name NAME --memory 6g --yes`), picks the route itself and says which and why; it
never asks "Docker or WSL?":

1. **Docker Desktop answers** (`docker info`): "Docker Desktop found, using it": install.ps1 with Windows PowerShell
   (its options as `-Name`, `-Memory`, …), or, with no PowerShell, install.sh in your WSL distro through Docker
   Desktop's WSL integration.
2. **A WSL Linux distro is here, no Docker Desktop**: "Using Docker inside your WSL Ubuntu: free, no Windows admin
   needed". install.sh runs inside that distro (the default one, never Docker Desktop's own), with its own
   requirements check; anything that needs that Linux's root is shown first, as on Linux (`--with-sudo`).
3. **No WSL yet**: the one Windows administrator step. It writes `%LOCALAPPDATA%\Kriya\kriya-admin-steps.cmd`
   (commented; each step checks first, so it is safe to run again: Virtual Machine Platform, Windows Subsystem for
   Linux, `wsl --update`) and prints it, then:
   - **a. Run it yourself, or give it to your IT** (the default; `--yes`): right-click → Run as administrator, restart
     if it says so, then run install.cmd again without admin: it checks again and continues (WSL ready → Ubuntu for
     your user with `wsl --install -d Ubuntu`, no admin, you choose its Linux user → route 2).
   - **b. Continue here** (`--with-admin`): after showing the same file, Windows' standard UAC prompt for just that
     file (PowerShell's `Start-Process -Verb RunAs`; without PowerShell, Windows Script Host's `ShellExecute "runas"`;
     a declined prompt falls back to a).

Downloads come from `KRIYA_ONE_DOWNLOAD` (default https://getkriya.in) with `curl.exe` (Windows 10 1803+), each checked
with `certutil -hashfile … SHA256` against SHA256SUMS. It keeps `%LOCALAPPDATA%\Kriya\install-state.txt` (route,
admin steps written, restart pending) but checks the machine again every run. Exit codes: 0 done, 3 a step is needed
first (then run it again), 1 an error. `install.cmd --check` prints only the requirements list on every route (Docker
Desktop: install.ps1 `-check`; WSL: install.sh `--check`). A real-PC test plan: [WINDOWS-TEST.md](WINDOWS-TEST.md).
install.ps1 (0.4.12) writes the same admin-steps file, with the same (a)/(b) choice and wording.

### The kriya-one command

The installer also installs itself as `kriya-one`: `~/.local/bin/kriya-one` on macOS and Linux (that folder added to
PATH in the shell's startup file when it isn't on PATH), `%LOCALAPPDATA%\Kriya\bin\kriya-one.cmd` + `kriya-one.ps1` on
Windows (added to the user PATH). It is the same script: `kriya-one <subcommand>` manages an installed Kriya One with
the options saved in `kriya-one.env`; anything else is the installer (`kriya-one install --name other …`).

```sh
kriya-one status [--json]             # health, version, ports, memory/CPU limits and use, disk cap, data folder, kept containers
kriya-one start | stop | restart
kriya-one menu                        # all of it as a numbered menu in the terminal
kriya-one panel                       # the control app ("Kriya One Server"): status and buttons in the browser
kriya-one help [--short]              # every command; --short: the cheat sheet the installer prints
kriya-one logs [-f] [--tail N]
kriya-one open                        # the app in the browser
kriya-one update [--check] [--yes]    # newer image on the registry? its version and the portal's CHANGELOG; then pull + recreate
kriya-one config                      # the saved options
kriya-one config --memory 8g --cpus 4 --disk 60 [--port P --bind A --network M --image I]   # change them, recreate (no pull)
kriya-one config --add-share PATH[:NAME][:ro] | --remove-share NAME | --shares | --share … (replace) | --no-share
kriya-one rollback                    # the container (and its options) from before the last update/config
kriya-one uninstall [--purge] [--yes] # --purge: also the data (asks; no terminal: add --yes), and the command when no Kriya One is left
kriya-one version | list | help        # list: every instance, its version, health, URL, memory, HTTPS address
kriya-one use NAME                    # the default instance for the commands without --name
kriya-one adopt --name NAME           # take over a container made by hand (below)
kriya-one services [list] [--json]    # the services as Settings → Models & services shows them; voice; the firewall ports
kriya-one services add ADDRESS [--kind K] [--label T] [--model M] [--voice V] [--protocol kriya|openai|auto] [--language L] [--default] [--token-stdin] [--no-test]
kriya-one services test|default|remove ID   # remove asks first (--yes: don't)
kriya-one voice [--mode browser|servers|off] [--asr ID] [--tts ID] [--fallback on|off]
kriya-one config --host-ports none|all|22,11434,8000-8010   # Settings → Devices → Network (no recreate; offers the restart)
kriya-one config --display-name TEXT --accent '#2f9e44'      # the badge (recreate)
kriya-one vocab list [--json]                               # Settings → Vocabulary, as lines `vocab import` reads
kriya-one vocab import FILE|- [--replace]                   # lines WORD or WORD: SOUNDS LIKE, …; a table Word | Sounds like; or vocab list --json
kriya-one brand [--assistant-name N] [--org B] [--logo FILE|-] [--no-logo] [--display-name T] [--accent C]
kriya-one join-code [--label TEXT] [--url ADDRESS]          # a join code for Kriya Host, with the commands to run
```

`status`, `logs`, `version`, `config` (showing the options) and `update --check` only report: when the container
engine isn't running they never start it (0.4.15, MACF2), they print what starts it (e.g. "Kriya One's engine (Colima,
in ~/Kriya/engine) isn't running. kriya-one start starts it") and exit 3. `status --json` (the control app) exits 0 with
`"docker":false` and that hint. `start`, `restart` and the shortcuts start the engine.

- `--name NAME` picks the instance (default: the one `kriya-one use` chose, else the only one installed, else
  `assistant`; `KRIYA_ONE_INSTANCE=NAME` works too); the data folder is found from
  `~/.config/kriya-one/<name>.dir`, which every install writes (`--data DIR` overrides it).
- `update` reads the registry anonymously (Docker Registry API v2, the Bearer token its 401 names), the image index's
  entry for this machine's architecture and its config's `org.opencontainers.image.version` label. It compares that
  with the running container's label and its RepoDigests. A version tag (`:0.4.0`) follows `latest`. The changes are
  the `## <version>` sections of `$KRIYA_ONE_DOWNLOAD/CHANGELOG` newer than the running one (the portal serves
  `release/kriya/*`, so a CHANGELOG there is published), plus an image label `one.kriya.notes` (a URL) when present.
  It first takes the portal's `install.sh` as the new `kriya-one` when SHA256SUMS matches and its `CLI_REV` is not
  older (`$CliRev` in install.ps1); bump `CLI_REV` when the command changes.
- `services` and `voice` (0.4.7) set Kriya One up without the browser: the container's server does the work (`docker
  exec -u upa … node /opt/upa/server/onecli-run.ts`, over a socket only the server's uid can open; see
  [SERVICES.md → From the command line](SERVICES.md#from-the-command-line-047)), so what they change is what Settings
  shows. When the services in use need a port the container's firewall doesn't open yet, they offer the restart that
  opens it (`--yes`: restart without asking), as Settings → Restart. A token goes in on stdin only
  (`echo "$TOKEN" | kriya-one services add … --token-stdin`). Exit codes: 0 done, 1 refused or failed (a failed
  `test` too), 2 a usage mistake. Windows' `kriya-one.ps1` has them too.
- `vocab`, `brand`, `join-code` and `config --host-ports` (0.4.9) do the rest of a setup or a migration the same way,
  so it needs no clicking: `kriya-one vocab list > words.txt` on one Kriya One and `kriya-one vocab import words.txt`
  on another (the owner on the machine: no approval card, as Settings → Vocabulary); `brand --logo FILE` and
  `vocab import FILE` send the file in on stdin. `brand --display-name/--accent` and `config --display-name/--accent`
  change the badge the installer set, so they recreate the container. `join-code` prints a code for Kriya Host and the
  commands to run on the machine to join (`--url`: the address it reaches this one at; default the public/HTTPS one).
  `config --host-ports` is Settings → Devices → Network: no recreate, the restart its firewall needs is offered (with
  other `config` options, their recreate applies it). An image before 0.4.9 says it is older. Windows' `kriya-one.ps1`
  has them too (0.4.10), with the same options and messages; its file goes in byte for byte (a logo is binary).
- `status --json` (0.4.8) is one line of JSON for programs (the control app): name, display, docker, installed,
  saved, state, health, version, image, port, url, engine, pending, setupDone, kept, data, … With Docker not running it
  still answers: `{"docker":false,"dockerHint":"Docker isn't running. Start it in Terminal: colima start", …}` (with
  Kriya One's own engine: "Kriya One's engine (Colima, in ~/Kriya/engine) isn't running. kriya-one start starts it …").
- Every install and update (the installer, the same install command again, `kriya-one update`) ends with a short cheat
  sheet of these commands, where the command lives and the control app; `kriya-one help --short` prints it again.
- `config` and `update` are `--upgrade` underneath: the old container is kept with its options in
  `~/Kriya/<name>/kept/<container>.env`, which `rollback` puts back.
- macOS with Colima: `config` grows the Colima VM (`colima stop`, `colima start --memory --cpu [--disk]`, after asking)
  when the new limits need more than it has (memory + 2 GB, the CPUs, disk cap + 20 GB). Windows: a memory limit
  above what WSL's VM has sets `memory=` under `[wsl2]` in `%USERPROFILE%\.wslconfig` (after asking; the rest of the
  file kept); it applies after `wsl --shutdown` and starting Docker Desktop again.
- The container gets `KRIYA_ONE_IMAGE`, `KRIYA_ONE_NAME` and `KRIYA_ONE_SHARES`: Settings → System shows the version,
  "Check for updates" (server/oneversion.ts, the same registry check), the shared folders (rw/ro from its mounts) and
  the exact `kriya-one update` / `kriya-one config --add-share` commands, since the container can't do either itself.

### The same install command again (0.4.8)

Pasting the install command again (the portal's, with or without `--name`) for a Kriya One that is installed here
already updates that one in place; it never sets it up from scratch. It finds its saved options
(`~/Kriya/<name>/kriya-one.env`, its folder from `~/.config/kriya-one/<name>.dir`), asks no questions, pulls the newest
image (a saved version tag such as `:0.4.7` follows `:latest`; `--image` wins), recreates the container with the
current options (`KRIYA_ONE_BIND` and the rest), also from a stopped (Exited) one, keeps the old one for
`kriya-one rollback`, and keeps the data. It says so:

```
Found your existing Kriya One "therapist" (0.4.7): updating it and keeping its settings, sign-in and data (~/Kriya/therapist).
…
Found your existing Kriya One "therapist": updated to 0.4.8 and kept your settings.
  Sign in with the password you chose before.
```

A setup that 0.4.7 moved aside on a Mac (`.one.untrusted-<n>`) comes back on that start (the newest one with a
password), and Kriya One restarts once onto the engine it chose; the browser lands on the sign-in page. With no
`--name` and questions on, the name question defaults to the one installed (Enter updates it; a new name installs
another one); with `--yes` (or no terminal) and one Kriya One here, that one is updated. A container made by hand
(no saved options) is only started, as before: `kriya-one adopt` first.

### The control app: "Kriya One Server" (0.4.8)

Next to the "Kriya One" shortcut, the installer makes a second one per instance, **Kriya One Server** ("Kriya One
Server (Therapist)"), on the Desktop and in the app list (Linux: `kriya-one-server-NAME.desktop`; macOS: a small .app
in `~/Applications/Kriya`; Windows: a .lnk on the Desktop and in the Start menu). It opens the control app,
`kriya-one-panel` (`deploy/one/panel`: Go, the standard library only, built for linux, darwin and windows × amd64 and
arm64, published next to install.sh and checked against SHA256SUMS; installed next to the `kriya-one` command):

- a page on `127.0.0.1` only, on a free port, with a random token in its address (a wrong token or another Host
  header is refused; a POST needs the page's own header), in the browser;
- status (running, stopped, Docker not running, with what starts it), version, address, engine, image, data folder;
- Open Kriya One, Start, Stop, Restart, Update (its output as it goes), Check for an update, Logs (the last 200 lines,
  live), Settings (the port and the image, the saved options, services, voice, a link to Settings in Kriya One), Roll
  back, Uninstall (type the name to confirm);
- every button runs the `kriya-one` command (`kriya-one.ps1` on Windows) with `--name`: the same code path as typing
  it, so it works with Kriya One stopped and never talks to the container itself;
- one per instance (a second launch opens the same page); it exits about 3 minutes after its page is closed.

Without the control app (no download for this machine), the shortcut opens `kriya-one menu` in a terminal; without a
terminal, the cheat sheet. The "Kriya One" shortcut removing its desktop copy once the app is installed never touches
"Kriya One Server"; a desktop copy deleted by hand stays deleted; `kriya-one uninstall` and `--no-shortcut` remove it.

### Several on one machine

Each Kriya One is **a separate person's private assistant**: its own container (`kriya-one-<name>`), data and
sign-ins (`~/Kriya/<name>`), engine, memory, password, ports, address and installed app. Nothing in one is visible to
another: no common folder (each one's `/shared` is its own `~/Kriya/<name>/shared`; a host folder is shared only when
`--share` names it, and the installer warns when two instances share the same one), its own Docker bridge network
(`kriya-one-<name>`: the two containers can't reach each other), its own firewall (the host stays closed to each), its
own memory/CPU limits and disk soft cap. Treat the machine's owner as able to read every instance's files (they are
their files on disk); the instances can't read each other's.

On a machine with Kriya One "professional" and Kriya One "therapist", for example:

```sh
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name professional --display-name Professional --https tailscale
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name therapist --display-name Therapist --accent '#2f9e44' --https tailscale
kriya-one list
kriya-one use professional            # kriya-one status / logs / update now mean professional
kriya-one status --name therapist
```

- **Ports**: 8810 (canvas 8910) or, when taken, the first free pair after it; the installer prints it. `--port P`
  chooses one (P and P+100 must be free).
- **HTTPS** (`--https tailscale`): `tailscale serve` on P+10000 and P+10100 when both are free on the tailnet, else
  the first free pair H, H+100 from 18000. An existing `tailscale serve` entry is never changed (`tailscale serve
  status --json` before and after shows it). Uninstall removes only this instance's entries: the pair it recorded in
  `~/.config/kriya-one/<name>.serve` when it made them (an install made by 0.4.1: its P+10000/P+10100 pair, when both
  proxy to its ports). The installer prints the HTTPS setup link with its code and the app hint for that address.
- **The app**: "Kriya One · Therapist" with a coloured dot on its icon (`--accent`, default a colour from the name;
  `none` for no dot): each person opens their own instance's HTTPS address in Chrome or Edge on their own computer and
  clicks Install (a phone: Add to Home Screen). Two apps on one computer install side by side (different manifest
  ids and names).
- **Kriya Host / the clicker**: a machine joins each instance with a Kriya Host of its own. The join command in that
  instance's Settings → Machines sets `KRIYA_HOST_HOME=~/.kriya-host-<name>` and `KRIYA_HOST_UNIT=kriya-host-<name>`
  (and `KRIYA_HOST_LAUNCHPAD_HEAL=off`); later `kriya-host` commands for it need the same two variables. A plain
  `kriya-host join` on a machine joined elsewhere picks `~/.kriya-host-<host>-<port>` by itself and says so. Any
  `KRIYA_HOST_HOME` other than `~/.kriya-host` gets a service of its own (named after the folder when
  `KRIYA_HOST_UNIT` is not given), and kriya-host leaves another folder's service alone unless `--replace` (0.4.8;
  `kriya-host status` shows the service and the folder it belongs to). One presenter can be grabbed by one Kriya Host at a time (docs/KRIYA-HOST-NPX.md).
- **The public address**: `--public-url https://…` when other devices reach it some other way than the HTTPS above
  (it is used for the setup line and the mail card; the container keeps using http://localhost:P for itself).

### Adopting a container made by hand

`sh install.sh --adopt --name NAME` (or `kriya-one adopt --name NAME`) reads a running or stopped `kriya-one-NAME` made
with `docker run` (the layout above: `~/Kriya/NAME/data` at /agent, `~/Kriya/NAME/home` at /home/agent) into
`~/Kriya/NAME/kriya-one.env`: its ports and address, memory (no limit stays `none`), CPUs, network, image, /shared
and the folders under /shared, the disk cap. Nothing is recreated; the next `kriya-one config` or `update` recreates
it with those settings (keeping the old container for `rollback`), adding only Kriya One's own variables.

### Docker Desktop: Kriya's own files on Docker volumes (0.4.12)

Docker Desktop's file sharing (Mac, Windows) shows file owners and modes but does not enforce them for a user without
capabilities ("fakeowner"): the assistant's user could read `state/state.json` (approvals, every session's token),
`.one/` (the password hash, secrets) and the browser profile whatever their owners. Docker volumes do enforce them.
So the installer tests it on every install and recreate (`--volumes auto`, the default): root writes a 0600 file in
`~/Kriya/<name>/data` from a throwaway container and uid 1000 (the agent, no groups or capabilities) tries to read it.
Where it can, the three folders go on volumes of their own, `kriya-one-<name>-state`, `kriya-one-<name>-one` and
`kriya-one-<name>-browser`, mounted over `/agent/state`, `/agent/.one` and `/agent/tool-data/web-browser/profile`;
everything else stays in the data folder (Finder/Explorer still see the files, chats and uploads). Elsewhere (Linux,
Docker Engine in WSL) nothing changes, so the data folder stays the one thing to copy. `--volumes yes|no` (install.ps1
`-Volumes`) decides yourself; it is saved (`KRIYA_ONE_VOLUMES` in `kriya-one.env`).

- **Moving in** (the first update on Docker Desktop, or forward again after a rollback): with the container stopped,
  a helper container in the new image copies each of the three folders that isn't empty into its volume, checks the
  copy (`diff -r`), then empties the folder (nothing is left there for the assistant to read), and sets the owners a
  Linux install has (`upa:agent` for state and `.one`, `kriya-browser:agent` for the profile).
- **Back** (`kriya-one rollback` to a container without volumes, such as 0.4.11, or a failed update): the volumes are
  copied into the folders, only where those are empty, in that container's image. The volumes are kept, and a later
  update moves the folder's newer copy in again. On Docker Desktop the files are readable by the assistant's user
  again while that older version runs.
- `kriya-one uninstall` keeps the volumes and says so; `kriya-one uninstall --purge` removes them with the data.
- `kriya-one config`, `status` and `list` (a FILES column) say where they are.
- **Back up**: `kriya-one backup` writes `~/Kriya/<name>/backups/kriya-one-<name>-volumes-<date>.tar` (0600: it holds
  the sign-ins and the password hash), beside the data folder, never in it. For a copy with nothing half-written:
  `kriya-one stop`, `backup`, `start`. The rest is the data folder: copy it as it is.
- **Restore** a backup (Kriya One stopped; a fresh install's volumes are replaced):

  ```sh
  docker run --rm -u 0 --entrypoint bash -v kriya-one-NAME-state:/v/state -v kriya-one-NAME-one:/v/one \
    -v kriya-one-NAME-browser:/v/browser -v ~/Kriya/NAME/backups:/b:ro ghcr.io/trueskillacademy/kriya-one:latest \
    -c 'for d in state one browser; do find /v/$d -mindepth 1 -delete; done; tar -C /v -xpf /b/FILE.tar'
  ```

The server says what it found: Settings → Security & logins → Command jail shows **File protection: on** (and "on
Docker volumes") or **off**, from the entrypoint's own probe (as the agent user, in each of the three folders).

### The command jail's network settings (0.4.14)

Commands the assistant runs go through the command jail, which only reaches the hosts it allows. The saved services
in Models & services are allowed by themselves. Add others in Settings → Security & logins → Command jail → **Extra
hosts commands may reach**. For a setting of the whole container, give these in the environment when you run the
installer (or `kriya-one config` / `update`):

| Variable | What |
|---|---|
| `KRIYA_JAIL_HOSTS` | more hosts commands may reach: `host[:port]` or `*.domain`, comma separated (an IP address works too: `192.168.1.50:8000`) |
| `KRIYA_JAIL_NET` | `full`: commands reach any host (no allow-list). `allowlist` (the default) |
| `KRIYA_JAIL_PASS_ENV` | names of environment variables passed into jailed commands, comma separated |

```sh
KRIYA_JAIL_HOSTS=192.168.1.50:8000,*.example.org kriya-one config --name NAME --yes
```

They are saved in `kriya-one.env` and passed again on every update, config and rollback. Set one to empty
(`KRIYA_JAIL_NET= kriya-one update`) to remove it. A value with anything other than host names, ports, `*`, `,`, `[`
and `]` (or variable names, for `KRIYA_JAIL_PASS_ENV`) is refused. They are never copied from the old container:
something set on a container by hand, and not saved, goes away at the next update. `KRIYA_JAIL=off` (no jail) is
never saved: give it again each time if you really want it.

### Upgrade, roll back, uninstall without the command

```sh
sh install.sh --upgrade [--name assistant] [--memory 6g …]   # pull again, recreate with the saved options (+ the new ones)
sh install.sh --rollback [--name assistant]                  # back to the container from before (again: forward)
sh install.sh --uninstall [--name assistant]                 # remove the container(s); the data stays
```

`--upgrade` stops the container and keeps it as `kriya-one-<name>-old-<date>` (stopped) before it starts the new one;
if the new one doesn't start, the old one comes back. `--rollback` swaps the newest kept one back in (a rollback across
a release that changed the data's format may need the newer version: the release notes say so). `--uninstall` removes
`kriya-one-<name>` and the kept ones, never `~/Kriya/<name>`. PowerShell: `-Upgrade`, `-Rollback`, `-Uninstall`.

## 2. docker run

```sh
mkdir -p ~/Kriya/assistant/data ~/Kriya/assistant/home ~/Kriya/shared
docker run -d --name kriya-one-assistant --hostname kriya-one --restart unless-stopped --stop-timeout 30 \
  --cap-add NET_ADMIN --cap-add DAC_READ_SEARCH --shm-size 1g --add-host host.docker.internal:host-gateway \
  -p 127.0.0.1:8810:7800 -p 127.0.0.1:8910:7900 -e KRIYA_ONE_PORT=8810 -e KRIYA_ONE_BIND=127.0.0.1 \
  -e TZ=Asia/Kolkata -e UPA_HOST_IPS="$(hostname -I 2>/dev/null | tr ' ' ',')" \
  --memory 6g --memory-swap 6g -e KRIYA_ONE_DISK_GB=50 \
  -v ~/Kriya/assistant/data:/agent -v ~/Kriya/assistant/home:/home/agent -v ~/Kriya/shared:/shared \
  ghcr.io/trueskillacademy/kriya-one:latest
open http://localhost:8810/setup                          # this machine: no setup code
docker logs kriya-one-assistant | grep 'setup code'      # another device: the code it prints
```

- `--restart unless-stopped` matters: when you save voice servers that need a new opening in the container's
  firewall, Kriya One restarts itself and the restart policy brings it back.
- `NET_ADMIN` is for the firewall the entrypoint sets up (it is dropped before anything else starts);
  `DAC_READ_SEARCH` lets the server read the Claude sessions' transcripts while they run as another user.
- Another port: publish `<port>:7800` and `<port + 100>:7900`, and pass `-e KRIYA_ONE_URL=http://localhost:<port>
  -e KRIYA_ONE_PORT=<port>` so the log prints the right link (the sign-in cookie is named after the port, so two
  instances on one machine don't sign each other out).
- `KRIYA_ONE_BIND=127.0.0.1` says the port is published on this machine only: the setup page then asks no setup code.
  Published on every interface (`-p 8810:7800`, or `KRIYA_ONE_BIND=0.0.0.0`), the server can't tell this machine from
  another device through Docker's proxy, so the setup code is asked on every device.
- A shared folder: `-v ~/Documents:/shared/docs:ro` (and `-e UPA_FILE_ROOTS=/shared:/shared/docs -e
  UPA_ADD_DIRS=/shared:/shared/docs`). Make `~/Kriya/shared/docs` first, so Docker doesn't make it as root.
- Host network (Linux): see [NETWORK.md](NETWORK.md) for the `docker run` line.

## 3. docker compose

```sh
docker compose -f deploy/one/compose.yaml up -d
docker compose -f deploy/one/compose.yaml logs kriya-one | grep 'setup code'   # only for another device
```

Settings go in the environment or a `.env` next to the file: `KRIYA_ONE_IMAGE`, `KRIYA_ONE_NAME`,
`KRIYA_ONE_PORT` / `KRIYA_ONE_CANVAS_PORT` (port + 100), `KRIYA_DIR` (default `~/Kriya`), `KRIYA_ONE_BIND`
(default `127.0.0.1`), `KRIYA_HOST_IPS`, `KRIYA_ONE_MEMORY` (default 6g), `KRIYA_ONE_DISK_GB` (default 50), `TZ`.
The installer's `~/Kriya/<name>/kriya-one.env` has the same names, so `docker compose --env-file
~/Kriya/<name>/kriya-one.env -f deploy/one/compose.yaml up -d` uses its answers (shared folders: the commented
example in compose.yaml).

## 4. Build it yourself

```sh
docker/build-one.sh                 # this checkout's agent image (kriya-agent:one-base), then kriya-one:local
KRIYA_ONE_IMAGE=kriya-one:local sh deploy/one/install.sh --port 8810
```

For another architecture, build `docker/agent.Dockerfile` with `docker buildx build --platform …`, then
`docker/one.Dockerfile` on it (the repository as the context) with `--build-arg BASE=<that image>`.

## First run

1. **Password**: a password of 8+ characters (only a scrypt hash is kept). On the machine Kriya One runs on, that is
   all. From another device (the LAN, Tailscale, HTTPS in front) the page also asks for the setup code, which only
   the install output and the container's log show, so nobody else on the network can claim an instance before its
   owner does. "This machine" is a request to `localhost` with no proxy headers, from loopback (no container, or the
   host network), or (Docker's bridge: never loopback, which there is a process inside the container) through a port
   the installer published on 127.0.0.1 only (`KRIYA_ONE_BIND`): Docker Desktop and colima on a Mac
   hand every request over from their own VM address, so the bind address is what tells.
2. **Name and brand**: the assistant's name, the business name and a logo (SVG up to 512 KB, cleaned of scripts and outside links; or PNG, JPEG or WebP up to 2 MB). The panel,
   the sign-in page and the pages the assistant designs use them.
3. **Engine**: the agent the assistant runs on: **Claude Code** (Anthropic: Claude Pro/Max or an Anthropic Console
   account), **Codex** (OpenAI: a ChatGPT plan, or an OpenAI API key), **Antigravity** (Google, the `agy` CLI, with
   a Google account) or a **Local model** (no sign-in, no cloud account: [below](#a-local-model-no-cloud-account)),
   with its model and effort. Each signs in with its CLI's own login inside the container:
   Claude Code shows a link and you paste back the code claude.ai shows; Codex shows an OpenAI link and a one-time code
   you enter there (the page sees it finish by itself), or takes an API key; Antigravity shows a Google link and you
   paste back the code Google shows. The logins stay in `~/Kriya/<name>/home` (`.claude`, `.codex`, `.gemini`), and
   Kriya never sees them. You can skip the sign-in: the chat then says where to sign in. Later: ⋯ → Kriya One settings
   → Engine switches the engine (Kriya One restarts onto it; the conversation carries over), and signs each engine in
   or out. Workers run on the same engine unless the assistant picks another for a job. The Codex CLI (0.166.0,
   Apache-2.0) is in the image for both x86_64 and arm64. Claude Code and the Antigravity CLI are proprietary, so they
   are not in the image: picking one installs it into `~/Kriya/<name>/home` (a minute or two, with its progress in the
   step; it needs the internet once) at the version Kriya One is tested with. See [ENGINE-CLIS.md](ENGINE-CLIS.md).
4. **Voice**: *In this browser* (the default: the speech models run in your browser on WebGPU or WASM; pick a
   speech-to-text and a speech model from three tiers each, Download now, Test; see
   [browser-voice.md](browser-voice.md)), *Voice servers* (a speech-to-text and a text-to-speech URL in the Kriya
   speech protocol: `POST /v1/transcribe`, `POST /v1/tts`, `GET /health`, tokens are optional) with a **Test** button that has the TTS say a line and the ASR hear it back, or
   *Off*. `localhost` means this machine. Below it, **Words to recognise**: names speech-to-text should get right.
5. **Done**: the chat opens. Later: ⋯ → **Kriya One settings** (or `/setup`) changes all of the above, and also holds
   secrets for tools (e.g. `GH_TOKEN`), the automations (Run now / Pause), the password, and what isn't in Kriya One yet.
   It opens on a page of categories (**Assistant**, **Voice & speech**, **Devices**, **Security & logins**, **Work**,
   **Coming later**) with a search box; each has its own link, e.g. `/setup#settings/voice`.

## A local model (no cloud account)

Kriya One needs no Claude sign-in, or any cloud account, to start: pick **Local model** in the first-run Engine step
and type the endpoint right there:

- **Base URL**: the server's address, e.g. `http://10.0.0.20:11434` (`localhost` is this machine). Claude Code adds
  `/v1/messages` itself; a trailing `/v1` is taken off.
- **Protocol**: *Anthropic-compatible* (`POST /v1/messages`): Ollama 0.14 or later, llama.cpp's `llama-server`, vLLM,
  or a LiteLLM proxy. *OpenAI-compatible* (`/v1/chat/completions` only) can't run Claude Code by itself, and Kriya One
  has no built-in translator: most such servers (Ollama, llama-server, vLLM) serve `/v1/messages` at the same address
  too, so pick Anthropic-compatible; otherwise put a translating proxy in front, e.g. LiteLLM
  (`litellm --model openai/<model> --api_base <its URL>`), and use the proxy's address.
- **Model**: **Fetch models** lists the server's `/v1/models`; or type the name.
- **API key** (optional): sent as `x-api-key` and `Authorization: Bearer`; kept in Kriya One's own folder, never
  shown again.

**Test** makes real requests: a short message (it must answer) and one with a tool (does the model call it? a
warning if not), and shows the context length when the server says it. **Test and continue** saves it in
Settings → Models & services (the same entry you see and edit there) and puts the engine on it. Finish restarts
Kriya One onto it: Claude Code then runs with `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the key, or a dummy),
`ANTHROPIC_MODEL` and `ANTHROPIC_SMALL_FAST_MODEL` (and every model alias) pointed at it, in a Claude Code home of its
own with no login, so nothing reaches or bills a Claude plan. Workers run on the same model unless the assistant
picks another engine for a job. No claude.ai sign-in is shown or needed, at setup or in the chat.

What to know:

- Web search and web fetch are Anthropic server-side tools: they aren't available on a local model (the assistant's
  own browser tool still works).
- The model needs good tool calling and a context of 32k tokens or more; how well the assistant works depends on it.
- You can sign in to Claude, Codex or Antigravity later: Settings → Assistant → Engine (Kriya One restarts onto it).

**From the installer**: `--model-url URL --model NAME` (PowerShell `-ModelUrl` / `-Model`, or `KRIYA_ONE_MODEL_URL` /
`KRIYA_ONE_MODEL`) preconfigures it: the first start tests it and saves it, and the Engine step opens on Local model
with it filled in (a key, if it needs one, goes in there). A model on this machine (`localhost` or one of its
addresses) gets its port opened in the container's firewall; the rest of the machine stays closed.

```sh
curl -fsSL https://getkriya.in/install.sh | sh -s -- --model-url http://10.0.0.20:11434 --model qwen3-coder:30b
```

## Other agents

Two or more Kriya Ones (a "Professional" and a "Personal", or one on another computer) can pass requests to each
other: ⋯ → Kriya One settings → **Other agents**. On the same machine they find each other in `~/Kriya/shared/.mail`;
pick the other one, **Generate** a shared secret and add this one on the other side with the same secret. On another
machine, give its URL instead (its port must be reachable from here). Then "ask Personal to …" in the chat hands it
over; the other answers in its own chat. Every message is signed with the shared secret; anything else is refused.

## Webhooks

An automation can start when a webhook is called (ask the assistant: "when this webhook is called, …"). Settings →
Automations shows each webhook's URL, its secret (on request) and **New secret**. Callers send the secret in the
`x-kriya-token` header. By default only programs on this machine can call it (`http://localhost:8810/hooks/<id>`).
For services on the internet, pick a **Webhook address**:

- **Tailscale Funnel**: on the host, `sh deploy/one/reach.sh --name <name> funnel on`. Only the webhook path
  (`/kriya-<name>/hooks`) goes public, on Funnel's port 10000 (`KRIYA_FUNNEL_PORT=443|8443` for another), never the
  panel. Needs Tailscale signed in on the host with Funnel allowed in the tailnet's policy. `funnel off` undoes it.
- **My own public address**: your reverse proxy or tunnel (`https://…` only) forwards `<address>/<id>` to
  `http://127.0.0.1:8810/hooks/<id>`, and nothing else.

## Open Kriya from other devices (HTTPS)

On this machine `http://localhost:8810` is all you need: browsers treat localhost as secure, so the microphone works.
A phone or another computer needs HTTPS. In **Settings → Devices → Open Kriya from other devices**, click **Turn on
phone access** (when Kriya Host is joined on this computer, no Terminal is needed: it checks Tailscale, guides you
through the one-time **MagicDNS** + **Enable HTTPS** switch in Tailscale DNS settings, and shows the HTTPS address and
a QR code). You can also click **Turn on phone access** in the **Kriya One Server** control app, or run one command on
the host (keeps your settings, sign-in and chats):

```sh
curl -fsSL https://getkriya.in/install.sh | sh -s -- --name <name> --https tailscale
```

Other modes on the card (**Only this computer**, **My home or office network (own certificate)**, **Anywhere, with my
own domain**) also apply through `--https local[:<address>]`, `--https domain`, or `--https off` (or `kriya-one https
on|off`):

| | Address | Devices |
|---|---|---|
| **Tailscale** | `https://<machine>.<tailnet>.ts.net:18810` (`tailscale serve`, the tailnet only) | nothing to install; Tailscale on each, HTTPS certificates on for the tailnet |
| **My network, own certificate** | `https://<LAN address>:18810` (Caddy, `tls internal`) | each trusts the root once: **Trust this device…** opens `/trust`, with a QR code for phones (`http://<address>:18811/trust`), the certificate, its fingerprint and the steps per system |
| **My own domain** | `https://kriya.<sub>.<domain>:18810` (Caddy, Let's Encrypt by a DNS-01 challenge through Cloudflare) | nothing to install; the name must point at this machine (a private IP is fine) |

The ports are the panel's port + 10000 (its canvas: + 10100; the Trust page: + 10001). Tailscale: when either is
served for something else already, the first free pair H, H+100 from 18000 instead (an existing `tailscale serve`
entry is never changed; [Several on one machine](#several-on-one-machine)). Caddy runs as its own
container (`kriya-one-<name>-caddy`, host networking) as Kriya One's server user, on `~/Kriya/<name>/data/.one/https`:
the CA's key and the Caddyfile (which holds the Cloudflare token in the domain mode) are readable by that user only.
The token is checked with Cloudflare before it is saved; it needs **Zone → DNS → Edit** for the domain. The domain mode
uses the `kriya-caddy` image (Caddy with the Cloudflare module: `docker build -t kriya-caddy:local deploy/caddy`, then
`KRIYA_CADDY_IMAGE=kriya-caddy:local`). `reach.sh https off` (and `--uninstall`) removes our serve entries (the pair
recorded when they were made) or our Caddy.
Docker Desktop (macOS, Windows) needs host networking turned on (Settings → Resources → Network) for the Caddy modes.

## Security, in short

- The ports bind to `127.0.0.1`. For your phone or another computer, use **Open Kriya from other devices** (above): Tailscale or
  Caddy in front. The microphone needs HTTPS when you're not on localhost.
- **The Kriya app on your phone**: Kriya One settings → Phone. Serve the panel and its canvas over HTTPS (Other
  devices above, or e.g. `tailscale serve --bg --https=8810 http://127.0.0.1:8810` and the same for 8910), save that
  address there, tap *Pair a phone* and scan the QR code with the app. See [PHONE.md](PHONE.md).
- The password hash, the secrets and the service tokens are in `~/Kriya/<name>/data/.one`, which the server owns
  (uid 990, mode 0700). The assistant's Claude sessions run as another user and can't read it. Your own host account
  can't read it either: to reset the password, `docker exec -u 0 kriya-one-<name> rm /agent/.one/one.json` and
  restart. That starts the first run again (password, name, voice). Secrets, the logo and the Claude login are kept.
- **The command jail** (0.4.12): every command the assistant and its workers run (npm install, scripts, builds) runs
  under Landlock + seccomp: the engines' sign-ins, `.one`, the agent state, the vault, keys and the browser profile are
  hidden from it, settings/hooks/memory/skills read-only, secret env cleared, the network limited to model APIs,
  Kriya and package registries; a canary `~/.aws/credentials` raises an alert when read. Settings → Security & logins
  → Command jail shows it. Details and limits: [COMMAND-JAIL.md](COMMAND-JAIL.md). `KRIYA_JAIL=off` on the container
  turns it off; Settings → Secrets → "Commands may use this" passes a secret to commands (`KRIYA_JAIL_PASS_ENV=NAME,…` for env set on the container); `KRIYA_JAIL_NET=full` opens their
  network; `KRIYA_JAIL_HOSTS=host,*.domain,…` adds hosts to the allow-list. Since 0.4.14 the services saved in
  Models & services are allowed by themselves, and Settings → Security & logins → Command jail → "Extra hosts commands
  may reach" adds others without touching the container.
- **The vault key apart**: `install.sh --vault-key-dir DIR` (saved for upgrades) keeps the vault's key in `DIR` on
  your machine, mounted at `/vault-key`, so a copy of `~/Kriya/<name>/data` alone can't open the vault; an existing
  key moves there on the next start. With docker run or compose: mount a folder (or a Docker secret file made from
  `data/.one/vault.key`, read-only) and set `KRIYA_ONE_VAULT_KEY_FILE` to the file in it. Back that folder up on its own:
  without the key the vault's values can't be opened.
- The container's firewall closes this machine (except the voice ports you configure) and leaves the local network
  open. Settings → Devices → **Network** opens ports of this machine (closed / a list / all) or closes the LAN too
  (it restarts to apply); `UPA_ALLOW_LAN=0` and `UPA_HOST_PORTS=…` on the container do the same. **Host network**
  mode (Linux, `--network host`) has no firewall at all. The trade-offs: [NETWORK.md](NETWORK.md).

## Windows

`install.ps1` does what `install.sh` does, natively in PowerShell with Docker Desktop (its WSL2 backend): the same
questions and options (`-Name`, `-Memory`, `-Share 'C:\Users\me\Documents:docs:ro'`, `-Upgrade`, `-Check`,
`-WithAdmin`, …; install.sh's spelling works too: `--memory 6g --check --with-admin`), data in
`%USERPROFILE%\Kriya`. No host network mode (Docker Desktop: the LAN works in the bridge already). `-Https tailscale`
runs `tailscale serve` itself, with the same rules as install.sh (an existing entry is never changed; the pair it makes
is recorded in `%USERPROFILE%\.config\kriya-one\<name>.serve` and is all that uninstall removes); `-Https local:ADDRESS`
saves the choice and the host's part (`reach.sh`, Caddy) runs in WSL, or see Settings → Devices → Open Kriya from other devices.
Several on one machine work as above: `-Name therapist -DisplayName Therapist -Accent '#2f9e44'`, the first free ports
without `-Port`, each its own `/shared` and Docker network, and `kriya-one list` / `kriya-one use NAME`. Under `irm | iex` there
are no options: set `KRIYA_ONE_YES=1`, `KRIYA_ONE_MEMORY=6g`, `KRIYA_ONE_SHARE=C:\a,D:\b`, … first, or use the
`& ([scriptblock]::Create((irm …)))` form. In WSL2 itself, `install.sh` works as on Linux (Docker Desktop's WSL
integration).

## Podman

The script uses Podman when Docker isn't there (`--userns=keep-id:uid=1000,gid=1000`, so the files stay yours).
Rootless Podman may not be able to set up the firewall. If it can't, the container logs that the host is not
restricted and runs anyway. Rootless Podman sets `--memory` only when the cgroup memory controller is delegated to
you; otherwise the script says it skips it. Podman is not tested in this cut.
