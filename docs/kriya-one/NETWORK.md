# Kriya One and your network

**Short answer: Kriya One runs on this computer, so it reaches what this computer reaches.** The server and the
engines connect to your model servers, voice servers, the LAN and the tailnet like any program you run. The commands
the assistant runs (npm install, scripts, builds, curl) are held tighter: they go out through Kriya's egress proxy,
which keeps them off the LAN and off cloud metadata addresses. Settings → Devices → **Network** and the Safety Shield
show and change this.

## Who reaches what

| | The server and the engines | The assistant's commands (the native guard) |
|---|---|---|
| The internet | ✓ | ✓, through the egress proxy (`KRIYA_EGRESS_ALLOW=host,*.example.com` makes it an allowlist) |
| Other machines on the LAN, the tailnet | ✓ | refused, unless LAN access is allowed (`KRIYA_EGRESS_LAN=allow`) |
| Cloud metadata / link-local (169.254.0.0/16, `metadata.google.internal`, …) | ✓ (it doesn't call them) | always refused |
| This computer (`localhost`) | ✓ | direct (`NO_PROXY` for `localhost`, `127.0.0.1`, `::1`); the guard keeps Kriya's own files and sign-ins out of their reach |
| LAN discovery (mDNS/Bonjour, SSDP) | ✓ | – |

The proxy is `server/egressproxy.ts`: every request is resolved first and refused when any of its addresses is in a
refused range, then sent to the address that was checked (no second lookup). It covers proxy-aware clients (curl, git,
npm, pip, Node and Python HTTP libraries, the engines); a program that ignores `*_PROXY` and opens raw sockets is not
stopped by it, and Settings → Security says so. On Windows the command's restricted token keeps it off the LAN
instead. Details: [COMMAND-JAIL.md](COMMAND-JAIL.md).

**Can Kriya reach…?** in Settings → Devices → Network tries a TCP connection to `host:port` from the server and says
yes, refused or no answer; it only tests this computer, the LAN and the tailnet, never internet addresses. The same
card shows the Kriya data folder's disk use. `localhost` in a URL you type into Settings (a voice server, a model
server) means this computer.

## The panel

The panel listens on `127.0.0.1:8810` (its canvas origin on 8910) by default: only this computer can open it.
`--bind 0.0.0.0` (install.sh; `-Bind` in install.ps1) listens on every interface, so every machine that reaches this
one can open the sign-in page: put HTTPS in front
([Open Kriya from other devices](INSTALL-ONE.md#open-kriya-from-other-devices-https)) and keep a strong password. For a
phone or another computer, Tailscale serve (`kriya-native.sh https on`) needs no other port opened.

Two Kriya Ones on one computer each take their own port pair (8810/8910, 8811/8911, …).

## Security, in short

| Choice | What the assistant's commands can reach | Who can reach the panel |
|---|---|---|
| The default | the internet, this computer's `localhost`; not the LAN or cloud metadata | this computer (`127.0.0.1`) |
| `KRIYA_EGRESS_LAN=allow` | also the LAN and the tailnet | this computer |
| `KRIYA_EGRESS_ALLOW=…` | only the listed hosts (plus `localhost`) | this computer |
| `--bind 0.0.0.0` | – | every machine that reaches this one: put HTTPS in front and keep a strong password |

In every case the assistant's commands run in the native guard and can't read `~/Kriya/<name>/agent/.one`.
