# Kriya Host with npx, from the Kriya portal

Kriya Host (the program that joins a machine to Kriya, [HOST.md](HOST.md)) is served from our own portal,
https://getkriya.in (also https://getkriya.in, the same files), as a small npm launcher. A machine with Node.js (18 or newer) joins with one command on
Linux, macOS and Windows alike, with no npm registry involved:

```sh
npx -y https://getkriya.in/kriya-host.tgz join https://<kriya> XXXX-XXXX-XXXX --name desk
npx -y https://getkriya.in/kriya-clicker.tgz join https://<kriya> XXXX-XXXX-XXXX     # a clicker only
```

Settings → Machines → Add machine shows this command next to the install script (the `npx` field of the join-code
API: `POST /api/host-machines/join-codes` on the launchpad, `POST /api/one/machines/join-code` on Kriya One, and the
`host-join-code` CLI; another portal with `KRIYA_PORTAL_URL` on the server).

## Usage

```sh
K="npx -y https://getkriya.in/kriya-host.tgz"
$K join [URL] CODE [--name NAME] [--root ~/kriya-jobs] [--claude PATH] [--clicker] [--no-start]
$K status       # settings, the service's state and name, what it reports to Kriya
$K stop         # stop the service now (it stays installed and comes back at the next login)
$K start        # install or update the service and (re)start it; safe to run again
$K update       # move to the newest kriya-host on the portal (host/latest.json), then start
$K uninstall    # stop and remove the service, delete the machine key (revoke it in Kriya too)
$K version
```

- `join` takes the address and the code as arguments (`--url`/`--code` still work; the address may also come from
  `$KRIYA_URL`; one without a scheme gets `https://`). After joining it installs and starts the login service itself
  (`--no-start`: only join; `install.sh`/`install.ps1` pass it and start the service themselves).
- The login service: **systemd --user** on Linux (`kriya-host.service`; `loginctl enable-linger` is tried so it keeps
  running after logout), a **LaunchAgent** on macOS (`ai.kriya.host`), a **Task Scheduler ONLOGON task** on Windows
  (`KriyaHost`). `install-service` is the old name of `start`.
- `start` (and so `join`) copies the binary out of the launcher's cache to `~/.kriya-host/bin/kriya-host[.exe]`
  (where `install.sh` puts it too) and the service runs that copy: it never depends on the npx or download cache.
- **kriya-clicker.tgz**: the same binary in clicker-only mode: `join [URL] CODE [--name N]` →
  `kriya-host join [URL] CODE --clicker-only [--name N]`; `learn` → `kriya-host clicker learn`; `start`, `stop`,
  `status`, `update`, `uninstall` as above.

## How the launcher gets the binary

The launcher (`npm/kriya-host/`, `npm/kriya-clicker/`: `bin/*.js`, `lib/platform.js`, no dependencies; Node's
`fetch` and `crypto`) maps `process.platform`/`process.arch` to host/build.sh's names and fetches from the portal:

| URL | |
|---|---|
| `<portal>/host/<version>/kriya-host-<os>-<arch>[.exe]` | os `linux`, `darwin`, `windows`; arch `amd64`, `arm64` (6 builds) |
| `<portal>/host/<version>/SHA256SUMS` | `sha256sum` output over those binaries (the portal's convention, like its `/SHA256SUMS`) |
| `<portal>/host/latest.json` | `{"version": "0.4.0"}`: the newest kriya-host, what `update` moves to |

1. The version: the launcher's own package version, or a newer one `update` moved to (`<cache>/current`), or
   `$KRIYA_HOST_VERSION`.
2. The cache, `~/.kriya/host/<version>/` (`$KRIYA_HOST_CACHE/<version>/`): the binary and the `SHA256SUMS` it was
   checked against. A cached binary that still matches is run without any request; `start` and `update` read the
   portal's `SHA256SUMS` again first.
3. Otherwise it downloads `SHA256SUMS`, then the binary, checks the binary's SHA-256 against its line, writes it to
   a temporary file (mode 0755) and renames it into place. **A binary that doesn't match, or isn't listed, is
   refused**: nothing is cached and nothing runs ("kriya-host-linux-arm64 doesn't match SHA256SUMS (expected …,
   got …): refusing to run it").
4. It runs it with stdio inherited and `KRIYA_HOST_LAUNCHER=1`, passing on the exit code and SIGTERM/SIGHUP (Ctrl-C
   reaches kriya-host directly).

Downloads are over **https only**; plain `http://` only from `127.0.0.1`, `localhost` or `[::1]` (local tests),
redirects included. The launcher downloads from `https://getkriya.in` (the same files as https://getkriya.in), or `$KRIYA_PORTAL_URL`.

Other settings: `KRIYA_HOST_BINARY` (run that binary, no download), `KRIYA_HOST_DRY_RUN=1` (print the URLs, cache
path and arguments as JSON, without downloading or running; `KRIYA_HOST_PLATFORM`/`KRIYA_HOST_ARCH` then stand in for
this computer's).

### Several Kriya Ones on one machine

A machine can be joined to more than one Kriya One (for example "professional" and "therapist"), each with a
Kriya Host of its own: its own folder (machine key, jobs' state), service and jobs folder, so a second join never
replaces the first one's key or service.

- **From Settings → Machines** of an instance other than "assistant", the join commands set it already:
  `KRIYA_HOST_HOME=~/.kriya-host-<name> KRIYA_HOST_UNIT=kriya-host-<name> KRIYA_HOST_LAUNCHPAD_HEAL=off npx -y …/kriya-host.tgz join URL CODE`.
- **A plain `kriya-host join URL CODE`** on a machine whose `~/.kriya-host` is joined to another address picks
  `~/.kriya-host-<host>-<port>`, the service `kriya-host-<host>-<port>`, the jobs folder `~/kriya-jobs-<host>-<port>`
  (unless `--root`) and `KRIYA_HOST_LAUNCHPAD_HEAL=off`, and prints them. A re-join to the same address is as before.
- **Kriya's address changed** and `KRIYA_HOST_HOME` (or `KRIYA_HOST_UNIT`) is set, as in the first point: the join is
  refused, so that a test can't replace a working one by mistake (0.5.10). Add `KRIYA_HOST_HOME_EXPLICIT=1` to do it.
- **Later commands** for that one need the same two variables: `KRIYA_HOST_HOME=~/.kriya-host-therapist
  KRIYA_HOST_UNIT=kriya-host-therapist npx -y https://getkriya.in/kriya-host.tgz status` (or `uninstall`).
  `KRIYA_HOST_HOME` alone finds it too (the name is saved in its `config.json`).
- **The clicker**: one presenter is grabbed by one Kriya Host at a time (EVIOCGRAB). Join the clicker-only host
  (`--clicker-only`) to the instance whose person uses the presenter.

### A second, isolated Kriya Host (tests)

| env | default | |
|---|---|---|
| `KRIYA_HOST_HOME` | `~/.kriya-host` | the config folder (machine key, jobs' state, `bin/`, logs) |
| `KRIYA_HOST_UNIT` | `kriya-host` for `~/.kriya-host`, else from the folder's name | the service: systemd unit `<name>.service`, launchd label `ai.kriya.<name>`, Windows task `<name>` |
| `KRIYA_HOST_CACHE` | `~/.kriya/host` | the launcher's download cache |
| `KRIYA_PORTAL_URL` | `https://getkriya.in` | where the launcher downloads from |

`join` saves a `KRIYA_HOST_UNIT` name in `config.json` (`"unit"`), so later commands with the same `KRIYA_HOST_HOME`
act on that service. The service gets `KRIYA_HOST_HOME`, `KRIYA_HOST_UNIT`, `KRIYA_HOST_LAUNCHPAD_HEAL`,
`KRIYA_HOST_TMUX_SOCKET` and `KRIYA_HOST_CLAUDE_TOKEN_FILE` when they are set at `start` (systemd `Environment=`,
launchd `EnvironmentVariables`, Windows `run --env K=V`); a default install's service files are unchanged.

### One service per folder (0.4.8)

Only `~/.kriya-host` gets the service `kriya-host` (`kriya-host.service`, `ai.kriya.host`, the task `KriyaHost`). With
another `KRIYA_HOST_HOME` and no `KRIYA_HOST_UNIT`, the name comes from the folder: `kriya-host-` and the folder's
name without a leading `.kriya-host-` (`~/.kriya-host-test` → `kriya-host-test`, `$TMP/home` → `kriya-host-home`; a
folder whose name gives nothing, such as `/srv/x/.kriya-host`, gets a short hash of its path). Before 0.4.8 such a
kriya-host used `kriya-host` and so rewrote and restarted the machine's own service.

Before `start` (and `join` without `--no-start`, before the join code is spent) writes a service, kriya-host reads the
installed one of that name. When it belongs to another folder (its `KRIYA_HOST_HOME`; none means `~/.kriya-host`), or
is not a Kriya Host service at all, it is left alone and kriya-host stops with which folder owns it (and the program
it runs) and how to go on: name a service of its own with `KRIYA_HOST_UNIT=kriya-host-<name>`, or take that one over
with `kriya-host start --replace` (`join --replace`, `install.sh --replace`, `install.ps1 -Replace`). `stop` and
`uninstall` leave another folder's service alone too. The same folder's service is replaced in place (an upgrade),
whatever program it ran before; a folder whose service already is `kriya-host` (its unit names that folder: an
install from before 0.4.8) keeps it. On Linux the unit goes to `$XDG_CONFIG_HOME/systemd/user` when that is set
(where systemd reads it), else `~/.config/systemd/user`.

`kriya-host status` shows it: `"serviceInfo"` has the service's `name`, its `file`, the `home` this kriya-host uses,
whether it is `installed`, the folder it belongs to (`ownerHome`), the program it runs (`exec`) and whether it is this
folder's `own`; a line under the JSON says the same, with a warning when it is another folder's.

```sh
export KRIYA_PORTAL_URL=http://127.0.0.1:18787 KRIYA_HOST_CACHE=$TMP/cache KRIYA_HOST_HOME=$TMP/home \
       KRIYA_HOST_UNIT=kriya-host-test-1 KRIYA_HOST_LAUNCHPAD_HEAL=off KRIYA_HOST_TMUX_SOCKET=kriya-host-test
# (without KRIYA_HOST_UNIT the service is kriya-host-home, from $TMP/home: never the machine's own kriya-host)
npx -y http://127.0.0.1:18787/kriya-host.tgz join http://127.0.0.1:18970 XXXX-XXXX-XXXX --name test --root $TMP/jobs
npx -y http://127.0.0.1:18787/kriya-host.tgz uninstall
```

## Caveats

- **macOS Gatekeeper**: the binaries are not signed or notarized. Node's `fetch` sets no quarantine attribute, so the
  launcher's download runs; a binary fetched with a browser is blocked until `xattr -d com.apple.quarantine <file>`.
  Signing and notarizing in CI would remove this.
- **Windows SmartScreen / Defender** may flag the unsigned `kriya-host.exe` the first time it runs. Code signing
  would remove this.
- `npx -y <url>` keeps the launcher tarball in npm's cache (not verified here: whether npm revalidates a changed
  `kriya-host.tgz` at the same URL; the portal sends `no-cache`). A machine that keeps an older launcher still gets
  newer binaries with `update`, which follows `host/latest.json`, not the launcher.
- Other platforms (linux/arm 32-bit, FreeBSD): build from source with `host/build.sh` and set `KRIYA_HOST_BINARY`.
- The checksums and the binaries come from the same portal, over https: they guard against a corrupt or tampered
  download and a broken cache, not against someone who controls the portal itself. Signed checksums (minisign or
  cosign) would be the next step.

## If we ever publish to npm

The launchers are ordinary npm packages (`npm/kriya-host`, `npm/kriya-clicker`; no dependencies, no install scripts),
so `npm publish --access public dist/portal/kriya-host.tgz` would work as is (the names `kriya-host` and
`kriya-clicker` were free on 2026-11-29). They would still download the binary from the portal. Publishing the
binaries to npm too (one package per platform with `os`/`cpu`, as optionalDependencies, esbuild's way) was the
earlier plan and was dropped for the portal.
