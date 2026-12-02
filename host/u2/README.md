# u2.jar (uiautomator2 server), patched: loopback bind, accessibility services kept on

`host/assets/u2-0.4.1-loopback.jar` is embedded in kriya-host. The phone bridge pushes it to the phone over the
user-paired adb and runs it with `app_process` for fast UI reads: no idle wait, visible nodes only, ~0.2 s instead of
`uiautomator dump`'s 2–10 s. See `host/pb_u2.go` and docs/PHONE-LINK.md §9.

| | |
|---|---|
| upstream | https://github.com/openatx/android-uiautomator-server-jar, tag `0.4.1` |
| commit | `1ebbe916835be9be298e619ffb859ddf157d09d1` |
| licence | MIT ([LICENSE](LICENSE), Copyright (c) 2015 xiaocong@gmail.com) |
| patch | [loopback.patch](loopback.patch): (1) one line in `AutomatorHttpServer`, `super(port)` → `super("127.0.0.1", port)`; (2) since batch 16, `InstrumentShellWrapper` connects UiAutomation with `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES` (every caller, so they share one connection) |
| build | [build-u2.sh](build-u2.sh) (`./gradlew assembleDebug`, as upstream's release workflow; JDK 17, SDK 34, build-tools 30.0.3); [build-u2-bootstrap.sh](build-u2-bootstrap.sh) fetches all of that into a scratch folder first and runs it |
| sha256 | `4250935b9da7f77952f88d7a119761da91a1723a4150bff1edfcf0364db8d3f7` (3 708 513 bytes; built 2026-11-06 on a linux/arm64 build machine, linux/arm64, with build-u2-bootstrap.sh: Temurin 17.0.21, aapt2/aidl via qemu-user; two clean builds gave the same bytes) |

**Reproducing it.** The bytes depend on the build machine's tools: on 2026-11-06 the b15 patch alone (the old jar,
`8357c148…ffd5f`) rebuilt on that machine differed from the committed jar only in the line numbers aapt2 wrote into
the compiled resource XMLs (and so the signature files); `classes*.dex` were identical. Build twice on one machine to
check a change; compare `classes*.dex` (`unzip`, then `cmp`) to compare across machines.

**Why the patch.** Upstream's only entry point (`com.wetest.uia2.Main`) starts NanoHTTPD with `super(port)`, which
binds **every interface** with no authentication. Its JSON-RPC includes `executeShellCommand`. Unpatched, anyone on
the phone's Wi-Fi or tailnet could control the phone while the server runs. With the patch, it listens on 127.0.0.1
only. The bridge also checks the bind address (`/proc/net/tcp*`, `ss`, `netstat`) before every session and refuses
the server (falling back to `uiautomator dump`) if the listening socket is not loopback-only.

**Why the flag (batch 16).** By default a UiAutomation connection *suppresses* the phone's accessibility services
while it is connected. On the user's Pixel that made Android show the accessibility chooser ("Tap a feature to start
using it", with "Kriya agent mode") again and again. With `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES` (API 24+) the
services stay on; the bridge also leaves that chooser out of what the agent reads (`host/pb_drive.go`, cleanNodes).

**What exposure remains.** Other apps on the phone can connect to `127.0.0.1:<port>` while the server runs. This is
the same class of exposure as scrcpy's `localabstract:` socket. To keep it small:
- The port is random for each session.
- The server starts with the first agent step and is killed about 2 minutes after the last one.
- It is also killed on `device_disconnect`, when agent mode is turned off, and when the bridge stops.

The bridge reaches the server through adb's `tcp:<port>` service. There is no `adb forward`, so nothing listens on the
bridge machine.
