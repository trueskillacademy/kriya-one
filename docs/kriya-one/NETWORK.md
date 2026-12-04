# Kriya One and your network

**Short answer: the assistant already reaches every IP and port on your LAN, with no port mapping.** Docker's default
network (the bridge) sends the container's outgoing traffic out through this machine (NAT), so
`http://10.0.0.20:8123` or `ssh 10.0.0.5` work from inside it. Port mapping (`-p 8810:7800`) is only for traffic
*into* the container: the panel. What Kriya One closes by default is **this machine itself** (the host), so that
services meant only for this computer (a database, another program's admin page, the Docker API) aren't open to the
assistant. Settings → Devices → **Network** changes that.

## The modes

| | Bridge (the default) | Bridge, "This machine: ports …" | Bridge, "This machine: all" | Host network (Linux, opt-in) |
|---|---|---|---|---|
| Other machines on the LAN, the tailnet | ✓ (LAN off: closed) | ✓ | ✓ | ✓ |
| The internet | ✓ | ✓ | ✓ | ✓ |
| This machine's services on its LAN address / `host.docker.internal` | closed | only those ports | ✓ | ✓ |
| This machine's services bound to `127.0.0.1` only | no | no | no | **✓** (`localhost` is this machine) |
| LAN discovery (mDNS/Bonjour, SSDP: Chromecast, printers, Home Assistant) | no | no | no | ✓ |
| A firewall inside the container | ✓ (`docker/upa-firewall`) | ✓ | off for the host | **none** (it would be this machine's own iptables) |
| The panel | `127.0.0.1:8810` via `-p` | same | same | binds `127.0.0.1:8810` itself (`--bind 0.0.0.0`: every interface) |
| Two Kriya Ones on one machine | ✓ (different `--port`) | ✓ | ✓ | ✓ only with different ports (they share the host's) |
| Docker Desktop (Mac, Windows) | ✓ | ✓ | ✓ | not offered |

"This machine" and "The local network" are in Settings → Devices → Network. They are kept in
`~/Kriya/<name>/data/.one/network.json` (the server's own file: the assistant's sessions can't read or plant it) and
applied by the container's entrypoint at the next start, so saving one that changes the firewall shows **Restart now**
(the container restarts itself; `--restart unless-stopped` brings it back). The assistant can change them too
(`network.hostPorts`, `network.lan`), but only after you approve each change. **Can Kriya reach…?** below them tries a
TCP connection to `host:port` from the server (the same firewall as the assistant) and says yes, refused or no answer;
it only tests this machine, the LAN and the tailnet, never internet addresses.

The ports form: `22, 11434, 8000-8010` (ports and ranges). They add to what the container was started with
(`UPA_HOST_PORTS`) and to the voice servers saved in Settings; "all" opens the whole host. `localhost` in a URL you
type into Settings (a voice server, a model server) means this machine: in the bridge Kriya One calls it as
`host.docker.internal` and opens that port for it.

## Host network (Linux only)

```sh
sh install.sh --network host              # a new one
sh install.sh --upgrade --network host    # switch an existing one (and --network bridge to go back)
```

The container shares this machine's network: the assistant reaches everything this machine can, like any program
you run yourself, including services bound to `127.0.0.1`, and LAN broadcast/multicast discovery works. The
installer then runs it with `--network host`, without `NET_ADMIN` (no firewall: inside the host's network it would
change this machine's own iptables, so the entrypoint skips it and logs `firewall skipped (host network)`), without
`-p`, and with `UPA_PORT`/`UPA_CANVAS_PORT` = your port and port + 100 and `UPA_HOST=127.0.0.1` (or `--bind`). The
entrypoint double-checks: it skips the firewall only when `KRIYA_ONE_NETWORK=host` *and* the network has more than
`lo` and one `eth0` (a container's own network); otherwise it keeps the firewall on.

```sh
docker run -d --name kriya-one-assistant --restart unless-stopped --stop-timeout 30 --network host \
  --cap-add DAC_READ_SEARCH --shm-size 1g \
  -e KRIYA_ONE_NETWORK=host -e UPA_HOST=127.0.0.1 -e UPA_PORT=8810 -e UPA_CANVAS_PORT=8910 \
  -e KRIYA_ONE_URL=http://localhost:8810 --memory 6g --memory-swap 6g \
  -v ~/Kriya/assistant/data:/agent -v ~/Kriya/assistant/home:/home/agent -v ~/Kriya/shared:/shared \
  ghcr.io/trueskillacademy/kriya-one:latest
```

Use it when the assistant must find devices by discovery, or use services this machine keeps to itself. Don't use
it on a machine with services you wouldn't let any program you install reach (the assistant runs code).

## Docker Desktop (macOS, Windows)

The bridge works the same: the LAN is reachable and the host is closed except the ports you open (on Docker Desktop
`host.docker.internal` is the Mac or the PC). The installers never offer host mode there. Docker Desktop 4.34 and
later has an opt-in "host networking" (Settings → Resources → Network → Enable host networking), but it is the Docker
VM's network forwarded at layer 4 (TCP/UDP), not the Mac's or PC's real interfaces: no LAN multicast or broadcast
discovery, and the container doesn't get the computer's addresses. Kriya One doesn't use it for itself (the Caddy
helper of [Open Kriya from other devices](INSTALL-ONE.md#open-kriya-from-other-devices-https) does).

## Its own LAN address (macvlan; not built in)

If you want the assistant to be a device on the LAN with an IP of its own (other machines reach it directly, DHCP
reservations, per-device firewall rules on your router), Docker's macvlan driver does it. It isn't part of the
installer: it needs the parent interface's name, a free address range, and **this machine can't talk to the container
over it** (by design), so the panel needs a second, ordinary network.

```sh
docker network create -d macvlan --subnet 10.0.0.0/24 --gateway 10.0.0.1 \
  --ip-range 10.0.0.240/29 -o parent=eth0 kriya-lan          # your interface and a range your DHCP doesn't hand out
docker network connect --ip 10.0.0.241 kriya-lan kriya-one-assistant
```

The container keeps its bridge (the panel on `127.0.0.1:8810`, the firewall) and gets `10.0.0.241` on the LAN.
The firewall treats that network like the LAN (open unless "The local network" is off). `ipvlan` (L2) is the same
with one MAC address for both, for networks that limit MACs per port (some Wi-Fi). Wi-Fi interfaces often don't allow
macvlan at all.

## Security, in short

| Choice | What the assistant can reach on this machine | Who can reach the panel |
|---|---|---|
| Bridge, host closed (default) | nothing (only the voice/model ports you save in Settings) | this machine (`127.0.0.1`) |
| Bridge, "ports 11434, …" | those ports on this machine | this machine |
| Bridge, "all" | every service on its LAN address and `host.docker.internal` (not ones bound to `127.0.0.1`) | this machine |
| Host network | everything, also `127.0.0.1`-only services (databases, other containers' published admin ports, a Docker API on TCP) | this machine (`--bind 0.0.0.0`: the LAN too) |
| `--bind 0.0.0.0` (any mode) | – | every machine that reaches this one: put HTTPS in front ([Open Kriya from other devices](INSTALL-ONE.md#open-kriya-from-other-devices-https)) and keep a strong password |

In every mode the assistant's sessions run as their own user without capabilities, can't change the firewall (the
entrypoint drops `NET_ADMIN` before anything else starts) and can't read `~/Kriya/<name>/data/.one`.
