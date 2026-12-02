# The app canvas: an Android phone the assistant drives

The `android-device` tool (tools/android-device/) gives an assistant an Android phone: a
[Cuttlefish](https://source.android.com/docs/devices/cuttlefish) virtual device on the host (arm64, Android 17 in the
reference setup). Its screen streams live onto the canvas, and the user can take control there. The assistant drives it
step by step with the same plain-words actions and vision grounding as the web browser.

```
 agent container                                    host machine
 ┌──────────────────────────────────┐               ┌──────────────────────────────────────────────┐
 │ mcp.mjs  (device_* verbs)        │── adb ───────▶│ :6520  Cuttlefish adbd (launch_cvd)          │
 │ server.mjs (canvas app backend)  │── adb ───────▶│        └ scrcpy-server (pushed): H.264, ctl  │
 │   lib/adb.mjs: adb in plain Node │               │                                              │
 │                                  │── HTTP+token ▶│ :6580  host/android-helper.mjs               │
 │                                  │               │        start/stop/status, device prep        │
 │                                  │               │ cvd-ebr:3128  egress proxy for the guest      │
 └──────────────────────────────────┘               └──────────────────────────────────────────────┘
        ▲ binary stream (fetch), POST input
 canvas app (app/: WebCodecs H.264 → <canvas>, touch/keys/text, sound)
```

## How it works

- **adb in plain Node** (`lib/adb.mjs`). The tool talks the adb wire protocol to the phone's adbd over TCP: CNXN, RSA
  AUTH with its own key in `state/adb/adbkey`, and streams for `exec:`, `shell:`, `sync:` and `localabstract:`. The agent
  image needs no adb binary and no new dependency.
- **The screen** (`lib/scrcpy.mjs`, `server.mjs`). The backend pushes scrcpy's server (Apache-2.0, `vendor/scrcpy-server-v5.0.1`,
  made read-only because Android 14+ refuses writable code) and starts it. It then opens the server's video, audio and
  control sockets as adb streams, so no `adb forward` and no extra port are needed. H.264 packets go to the page as one
  long binary `fetch` response (`app/video-wire.js`). upa's proxy streams HTTP but carries no WebSockets, and WebRTC
  would need UDP from the container, so neither of those was usable. The page decodes with WebCodecs onto a `<canvas>`.
  A new viewer gets a fresh key frame at once (scrcpy's RESET_VIDEO). A viewer that falls behind skips to the next key
  frame. One mirror serves every viewer; it starts with the first and stops 30 s after the last leaves.
- **Input.** Taps, drags, the wheel, typing and Android's Back/Home/Recents go back as `POST api/input`. They are
  injected through scrcpy's control socket as touch, scroll, text and key messages, byte for byte as scrcpy v5.0.1's own
  serializer writes them (tested against its vectors).
- **Sound** (optional). The speaker button restarts the mirror with `audio=true`, which adds about 0.5 s. Opus packets
  stream in the web-browser tool's audio format and play through its jitter-buffered player (`app/audio*.js`, copied).
- **The canvas origin** (item 56). The app runs in the canvas origin's sandbox (opaque origin, `/_c/<token>/…`). All
  its URLs are relative, and its POSTs go through the origin's CORS preflight. `test/app.browser.mjs` runs it exactly
  like that, with the real `server/canvasorigin.ts`.
- **Without WebCodecs.** WebCodecs needs a secure context: `https://` (Tailscale, Caddy) or `localhost`. On plain
  `http://<LAN IP>` the app falls back to screenshots, about 1.5 per second. Serve Kriya over https for the live video.
- **Scrolling the phone with the keys (item 85).** With the live view the item in the panel's **Review mode** (or the
  panel in browser full screen), ↑ ↓ and PageUp / PageDown (a presenter clicker sends these; the clicker's ▲ ▼, its
  half-page double / long press and the TV clicker bridge's up / down too) scroll *inside the phone* instead of the
  panel: a short swipe per arrow (18% of the screen), about a screen per page key (75%), at the centre of the screen
  and clear of the status and navigation bars; ↓ / PageDown show further down the page (the finger swipes upward).
  The finger moves for ~180 ms and rests ~80 ms before it lifts, so Android doesn't fling. ← → keep their meaning
  (nothing). A key the clicker map binds to another action (a presenter button learned as *approve* or *changes* for
  hands-free approvals, talk …) stays the clicker's. The view's status line says "↑↓ PgUp/PgDn scroll the phone" while
  it is on; Settings → Clicker → **Phone scroll keys** turns it off (per browser, `localStorage` `upa.phoneKeys`).
  How: the canvas frame is on its own origin, so the panel (`web/phonekeys.js`, hooked into `app.js` reviewScroll)
  posts `{upa:'phone-scroll', dir, amount}` to the view, which sends the swipe as touch down / move / up through
  `api/input`, one event per request in order (`app/keyscroll.js`); the same path as Take control, so it works for
  the user's phone and the emulator (its mirror; without the mirror the emulator only taps). With the focus inside
  the view (and not in Take control) its keys do the same. Tests: `test/phonekeys.test.ts`,
  `tools/android-device/test/keyscroll-test.mjs`, `tools/android-device/test/phonekeys.browser.mjs` (the real panel
  in review mode, the fake phone).

### Measured on the reference host (DGX Spark, GB10, Cuttlefish with gfxstream)

| What | Result |
|---|---|
| Boot (`device_start`, `--resume`) | 19 s (54 s the first time, while it formats the 24 GB userdata) |
| First frame in the live view | 0.9–1.1 s after the page opens (mirror start 0.45 s, first key frame 0.56 s) |
| Input latency: Back pressed in the page → changed pixels on the canvas | 102–200 ms, median 169 ms (Android's own transition included) |
| Frame rate | 28–30 fps while scrolling or playing video, 720×1280 H.264 Constrained Baseline, about 4 Mbit/s |
| `device_read` (uiautomator dump) | about 2 s |
| `device_act` with LocateAnything grounding | 2.5 s |
| `device_screenshot` | about 0.1 s |
| Host RAM / CPU while running | about 7–8 GB RSS (6 GB guest), 25–60 % of one core when idle |

## The verbs (MCP)

| Verb | Does | Notes |
|---|---|---|
| `device_start` / `device_stop` / `device_status` | power, through the host helper | Apps and settings are kept between starts (`--resume=true`, /data on `~/cuttlefish/play/userdata.img` with `--data_policy=use_existing`; the guest is synced before `stop_cvd`). `device_status` says `data_reset: true` if Cuttlefish still wiped /data at a start. |
| `device_show` | opens the live view on the canvas | |
| `device_screenshot` | PNG, returns the path only | |
| `device_read({query?, max_chars?})` | the screen as rows: `label [button\|field\|on\|off] @x,y` | Wrapped as untrusted (`untrusted_wrap`). A flagged screen shows the guard's banner in the live view. |
| `device_act({instruction, approval_id?})` | a step in plain words, e.g. "tap the Login button", "type 'x' into the search field", "scroll down 3 times", "open WhatsApp", "press back"; steps joined with "then" | Grounded with the vision service on a screenshot (same services and API as `browser_act`), falling back to the UI text. A model guess on an element whose text doesn't match a named target is not tapped. |
| `device_tap({x,y} \| {text}, long?)` / `device_type({text, target?, enter?})` / `device_swipe` / `device_key` | exact steps | `device_type` types ASCII only (Android's `input`); the live view types anything. |
| `device_apps` / `device_open({app})` | list apps, open by package or name | |
| `device_install({apk} \| {package}, approval_id)` | APK from `/shared` or the agent's folders (pushed, then `pm install -r -g`), or a Play package through Aurora Store on the phone | Returns after 45 s at most; a big app keeps installing and `device_apps` shows it. |
| `device_grounding({use?})` | shows or switches the vision model | The live view's dropdown does the same. |

**Approvals.** Every install, and any tap whose step or target sends, posts, shares, pays, orders, transfers or calls,
needs `approval_id` from an approved `request_approval({action: "android-device.send" | "android-device.install",
target: <app package or apk name>})`. The tool checks it with `outward_check`, as `mail_send` and the flow tools do.
Without it nothing happens, and the result tells the assistant how to ask. In an untrusted worker (`UPA_UNTRUSTED=1`)
the phone is read-only.

## Setting it up on a host

1. **Cuttlefish** (once, root): Google's `cuttlefish-base` and `cuttlefish-user` packages, the user in the `kvm`,
   `cvdnetwork` and `render` groups, and a device image plus host tools from `cvd fetch` (e.g.
   `aosp-android-latest-release/aosp_cf_arm64_only_phone-userdebug`). Use `NEEDRESTART_MODE=l` with apt, so it can't
   restart unrelated services.
2. **An instance home for the assistant's phone** (no root). Make a folder next to the images (e.g.
   `~/cuttlefish/play`) with symlinks to the host tools (`bin etc lib64 usr` and the rest of the host package). The
   helper then gives it its own 24 GB `userdata.img` and keeps its state between starts. The stock images stay
   untouched.
3. **The host helper** (no root): `node tools/android-device/host/android-helper.mjs`. It listens on `0.0.0.0:6580`
   (`ANDROID_HELPER_PORT`) and makes a token in `~/.config/kriya-android-helper/token`. Run it as a service: a control
   panel app, or a systemd user unit:
   ```
   [Service]
   ExecStart=/usr/bin/node /opt/kriya/tools/android-device/host/android-helper.mjs
   Environment=CF_HOME=%h/cuttlefish/play
   Restart=on-failure
   ```
   Settings: `CF_HOME`, `CF_IMAGES`, `CF_CPUS` (4), `CF_MEM_MB` (6144), `CF_GPU` (gfxstream),
   `ANDROID_HELPER_PROXY=0` to turn the egress proxy off, and `ANDROID_HELPER_PROXY_BIND`.
4. **The agent** (launchpad):
   - Put the helper's token in the agent's secrets as `ANDROID_HELPER_TOKEN`.
   - Allow the host ports **6520** (adb) and **6580** (the helper) under agent settings → Network (`hostPorts`). The
     container reaches them as `host.docker.internal`. Nothing else is needed: the video, audio and input all ride the
     adb connection.
   - For grounding, a `vision` service in Settings → Services (LocateAnything or Holo), as for the browser.
   - A phone on another machine: set `ANDROID_ADB` / `ANDROID_HELPER_URL` in the tool's environment and allow those
     destinations (`UPA_ALLOW_DESTS`).

**Why a helper, and not the host-worker channel.** Starting a phone is a 20 s, password-less, idempotent operation the
assistant does often. A host worker is a whole Claude session per request, needs the user's approval each time, and
can't answer `status` cheaply. The helper is about 250 lines with no dependencies. It does only start/stop/status and
the device prep, behind a token, and has no shell or file access to offer. adb itself carries no authentication on
Cuttlefish's TCP port, so the real boundary is the firewall: allow 6520 only to the agents that should have the phone.

**The guest's internet.** On a host whose firewall drops forwarded traffic (Docker sets the FORWARD policy to DROP),
the guest reaches its virtual router but not the internet. Fixing that needs root (e.g. `iptables -I DOCKER-USER -i
cvd-+ -j ACCEPT` plus a return rule). Instead, the helper serves a small HTTP/HTTPS proxy on the Cuttlefish bridge
(the `cvd-ebr` bridge's address, port 3128: reachable from the guest and the host only) and sets it as Android's global proxy after boot.
The bridge only has an address while Cuttlefish runs, so the helper looks for it again at every start.
It refuses private, loopback, link-local and CGNAT destinations, so apps on the phone can't reach the host's or the
LAN's services through it. Apps that ignore the system proxy get no network.

## Google Play on the phone (spike, item 58 part A)

- **GApps.** MindTheGapps 17.0.0-arm64 (2026-10-22) installs on the userdebug image: `adb root`, `disable-verity`, a
  reboot, then `adb remount` (overlayfs) and push its `system/product` and `system/system_ext`. Leave out SetupWizard
  and the big optional apps. GMS 26.11.36 comes from the `gmssystem` APEX, and the Play Store opens to "Sign in". Signing
  in needs the user's own Google account, and the device is uncertified. The overlayfs scratch takes 8 GB of userdata,
  hence the 24 GB data image.
- **Aurora Store** (F-Droid, GPL-3.0) with its anonymous login installs Play apps without an account, in 25–36 s each.
  `device_install({package})` uses it.
- **Play Integrity** fails (`GOOGLE_SERVER_UNAVAILABLE`, not certified). Apps that require it refuse to run: banking and
  UPI, and some delivery apps. For example, Swiggy shows "Security issue identified: … block access via unsecured
  devices".

| App | Installs | Launches | Works |
|---|---|---|---|
| WhatsApp | yes (36 s) | yes, warns "custom ROM" | reaches number entry; registration needs a real number by SMS |
| Google Maps | yes (26 s) | yes | search, tiles, place pages, share: all work |
| YouTube | yes (26 s) | yes | home feed, plays video (and picture-in-picture) |
| Swiggy | yes (26 s) | blocks | "Security issue identified" (root/emulator check) |
| PhonePe (UPI) | yes (28 s) | yes, to the phone-number login | UPI binding needs a SIM; Play Integrity fails |

## Files

`tools/android-device/`:
- `mcp.mjs` the verbs; `server.mjs` the canvas backend; `start.sh`; `manifest.json`;
- `lib/`: `adb.mjs`, `scrcpy.mjs`, `device.mjs`, `ui.mjs`, `act.mjs`, `vision.mjs`, `helper.mjs`, `untrusted.mjs`;
- `app/`: the canvas page (`index.html`, `app.js`, `app.css`, `video-wire.js`, `keyscroll.js` the review-mode keys, and the browser's sound player);
- `host/android-helper.mjs`: the host helper;
- `vendor/scrcpy-server-v5.0.1` (sha256 `764eb6f7…bc536`, from Genymobile/scrcpy's v5.0.1 release);
- `test/`: `adb-test`, `scrcpy-test`, `ui-test`, `helper-test`, `mcp-test`, `app.browser.mjs` and the fakes (`fake-adbd.mjs`, a recorded H.264 fixture).

The user's own phone (the Kriya app in agent mode) uses the same verbs and live view with `device`: see
[PHONE-LINK.md](PHONE-LINK.md).
