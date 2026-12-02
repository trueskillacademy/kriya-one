# kriya-host

Join this computer to Kriya as a machine its agents can work on, with one command (Node.js 18 or newer):

```sh
npx -y https://kriya-ai.web.app/kriya-host.tgz join https://your-kriya.example ABCD-EFGH-JKLM --name desk
```

Get the address and the one-time code in Kriya → Settings → Machines → Add machine. `join` trades the code for this
machine's own key (kept in `~/.kriya-host/config.json`, 0600) and installs a login service that keeps it connected
(systemd --user on Linux, a LaunchAgent on macOS, a logon task on Windows). Nothing listens on this machine: it
connects out to Kriya. No root needed.

```sh
npx -y https://kriya-ai.web.app/kriya-host.tgz status      # its settings and the service's state
npx -y https://kriya-ai.web.app/kriya-host.tgz stop        # stop the service (it stays installed)
npx -y https://kriya-ai.web.app/kriya-host.tgz start       # install or update and start it again
npx -y https://kriya-ai.web.app/kriya-host.tgz update      # move to the newest kriya-host, restart the service
npx -y https://kriya-ai.web.app/kriya-host.tgz uninstall   # remove the service and the machine key
```

This package is a small launcher with no dependencies. It downloads the static kriya-host binary for this computer
from the Kriya portal (`/host/<version>/kriya-host-<os>-<arch>`), checks it against the portal's
`/host/<version>/SHA256SUMS` (a mismatch: it refuses to run it), and keeps it in `~/.kriya/host/<version>/`.
`KRIYA_HOST_BINARY=/path/to/kriya-host` runs another binary instead.
