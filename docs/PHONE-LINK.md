# Your real phone as a Kriya device (PHONE-LINK v1)

The android-device tool drives the user's own Android phone exactly like the Cuttlefish emulator: the same `device_*`
verbs with `device: "<phone id or name>"`, the same result lines, grounding, markers and approvals, and the same live
view with take-control. The phone runs the Kriya app with **agent mode** on (an AccessibilityService for the screen's
tree, gestures, text, global keys and screenshots; MediaProjection for the video) and keeps one outbound WebSocket to
the launchpad. This page is the protocol (sections 1–6, the contract both sides build to), then setup, security and
the code map. The contract's working copy, with the Q&A between the two workers, is in the batch-10 job folder.

Things marked **MUST** are what the server relies on; everything else is advice.

> **App side retired (batch 19).** The Kriya Android app no longer has agent mode (1.2.0 removed its stub
> `RequestRouter` / `OpHandler`, the accessibility service and the screen share): the USB bridge (`host/pb_*.go`) is
> the phone link's client now. What the app does for the agent is phone actions over the voice session
> (PHONE-ACTIONS.md).

## 1. The picture

```
 Kriya app (phone, agent mode)                 launchpad (its host)                        agent container
 AccessibilityService + MediaProjection        launchpad/server/phonelink.ts               tools/android-device
        │  WSS, outbound, long-lived               │ per-owner registry of phones            │ device: "<phone>"
        └── GET /api/device/phone-link ───────────►│ relay: req/res, video, input ◄──────────┤ via the agent's upa
            Authorization: Bearer upad_…           │ /agent-api/phones… (agent token,        │ server (verb phone_link
            Sec-WebSocket-Protocol:                │ owner check)                            │ and /api/phone-link/…)
              kriya-phone-link.v1
```

- The phone connects **out** to the launchpad; nothing listens on the phone. It works wherever the app already reaches
  the launchpad for `/api/device/*` (SMS codes, the agent list): the `server=` URL of its `kriya://setup` link, i.e. the
  launchpad's HTTPS address over **Tailscale** (`tailscale serve`) or over the **LAN** through secure access (Caddy,
  docs/SECURE-ACCESS.md). Both proxies pass WebSocket upgrades through unchanged (Caddy's `reverse_proxy` and
  tailscale serve do this by default; no config change). The launchpad itself binds 127.0.0.1, so a bare
  `http://<lan-ip>:8800` is not a supported address.
- **Transport: WebSocket** (RFC 6455) over that HTTPS address. Why not long-poll/streamed HTTP: take-control needs
  low-latency input to the phone and video from it at the same time; one socket does both, OkHttp (already in the app)
  has a WebSocket client with ping support, and both proxies carry it. The agent side stays plain streamed HTTP (the
  agent's upa proxy carries no WebSockets, as for the emulator's live view).
- **Authentication**: the phone's existing device token (`upad_…`, the one `/api/device/sms` uses) in the
  `Authorization: Bearer` header of the upgrade request. Only a phone **paired by a user** (My account → the app pairs
  itself with `POST /api/me/devices`, so the device has an `owner`) may link; an admin-made device without an owner is
  refused (close code 4403) with "pair this phone from My account".
- **Who may drive it**: only agents **owned by the phone's owner** (registry `agent.owner === device.owner`). Not
  agents shared with them, not admins' agents. Another owner's agent gets 404 "no such phone" (it can't even see it).
- The agent's android-device tool reaches a phone like this: tool → its agent's upa server (`POST /api/agent/phone_link`,
  session token) → launchpad agent API (`/agent-api/phones/…`, the agent's launchpad token, owner check) → the socket.
  The live view's backend gets a short-lived **ticket** (bound to one agent and one phone, 15 min, renewed) for the
  video stream and take-control input.

## 2. Connecting

```
GET /api/device/phone-link HTTP/1.1
Host: <launchpad>
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Version: 13
Sec-WebSocket-Key: …
Sec-WebSocket-Protocol: kriya-phone-link.v1
Authorization: Bearer upad_…
```

| answer | meaning | what the phone does |
|---|---|---|
| `101` + `Sec-WebSocket-Protocol: kriya-phone-link.v1` | linked | send `hello` at once |
| `401` | unknown/revoked token, or its user disabled/deleted | stop; tell the user to pair again |
| `403` | the device has no owner (admin-made) | stop; "pair this phone from My account" |
| `426` | not a WebSocket upgrade, or no v1 in the protocols | stop; app too old/new |
| `429` | too many connections from this device (≥ 6 per minute) | back off |

- One live link per device: a new link from the same device **replaces** the old one (the old one is closed with 4409).
- Reconnect after any drop with backoff 1 s, 2 s, 4 s … max 60 s, ±20 % jitter; reset the backoff after 60 s connected.
  Don't reconnect after close codes 4401, 4403, 4426 (until the user does something).

**Close codes** (server → phone): 4400 bad message / protocol error · 4401 token revoked while linked · 4403 not
allowed (no owner) · 4408 no `hello` within 10 s, or 3 missed pings · 4409 replaced by a newer link · 4413 message too
big · 4426 unsupported version · 4429 rate limit. The phone closes with 1000 when the user turns the link off (after
sending `stop`), 1001 when the app goes away.

## 3. Frames

- **Text frames** carry one JSON object each, with a `type`. Server → phone ≤ 64 KiB. Phone → server ≤ 16 MiB (a
  screenshot is base64 inside JSON). Bigger: closed with 4413.
- **Binary frames** carry video only, phone → server: exactly **one app/video-wire.js message per frame**:
  `[type u8][length u32 big-endian][payload]`, types `INFO=1`, `CONFIG=2`, `KEY=3`, `DELTA=4`, ≤ 4 MiB each. The server
  forwards them byte for byte to the live view (which already decodes this framing for the emulator).
- Unknown `type`s and unknown fields are ignored by both sides (that is how v1 grows; see Versioning).

## 4. Messages

### 4.1 hello (phone → server, first message) and welcome

```json
{"type":"hello","v":1,
 "app":{"version":"0.4.0","build":40},
 "device":{"manufacturer":"Google","model":"Pixel 8","android":"15","sdk":35},
 "screen":{"w":1080,"h":2400,"density":420,"rotation":0},
 "agentMode":true,
 "caps":["ui_dump","tap","long_press","swipe","gesture","key","set_text","open_app","open_url","list_apps","screenshot","foreground","video","input"]}
```

- `screen.w/h`: the real display size in pixels **in the current rotation** (the space of every x, y in this
  protocol). `density`: dpi. `rotation`: 0/1/2/3 (Surface.ROTATION_*).
- `agentMode`: is the AccessibilityService on **and** has the user turned agent mode on in the app. A phone may link
  with `agentMode:false`: it then shows as "online, agent mode off" and every request answers `agent_mode_off`.
- `caps`: the ops (below) this build does. Asking for one that isn't listed answers `not_supported`.

Server answer:

```json
{"type":"welcome","v":1,"phone":{"id":"d1a2b3c4","name":"Pixel 8"},"pingS":20,
 "limits":{"maxText":16777216,"maxBinary":4194304,"maxInFlight":4}}
```

### 4.2 status (phone → server, whenever something below changes; at most 2 per second)

```json
{"type":"status","agentMode":true,"screen":{"w":1080,"h":2400,"density":420,"rotation":0},
 "foreground":"com.whatsapp","locked":false,"secure":false,"sensitive":false,"video":false,"battery":{"pct":81,"charging":false}}
```

All fields optional (send what changed). `secure`: the window in front has FLAG_SECURE (if known). `sensitive`: the
app's own check says this is a payment/PIN screen (see 4.6). `video`: capture is running.

### 4.3 stop (phone → server): the user turned agent mode off

```json
{"type":"stop","reason":"user"}
```

The server marks the phone `agentMode:false`, stops its video viewers, and fails what's pending with `agent_mode_off`.
To turn agent mode back on, the phone sends `status {"agentMode":true}`. To leave entirely, send `stop` then close
with 1000. `reason`: `user` | `service_killed` (the AccessibilityService went away) | `screen_off_policy` | other text.

### 4.4 heartbeat

- Server → phone every `pingS` (20 s): `{"type":"ping","t":1730550000000}`; phone answers `{"type":"pong","t":<same>}`
  within 10 s. 3 missed → closed with 4408.
- The phone may send `{"type":"ping","t":…}` too; the server answers `pong`. WebSocket control pings (OkHttp
  `pingInterval`, 30 s recommended) are answered by the server as well.

### 4.5 requests (server → phone) and results

```json
{"type":"req","id":"r42","op":"tap","args":{"x":540,"y":1200},"timeoutMs":15000}
{"type":"res","id":"r42","ok":true,"result":{}}
{"type":"res","id":"r42","ok":false,"error":{"code":"agent_mode_off","message":"Agent mode is off on the phone"}}
```

- At most `maxInFlight` (4) requests in flight; the phone may run them one at a time, in order. **MUST** answer each
  `id` exactly once (late answers after `timeoutMs` are dropped by the server).
- All coordinates are **screen pixels** in the current rotation, the same space as `ui_dump` bounds. (Video input
  events are the exception: 0..1, see 4.8.)

| op | args | result | notes |
|---|---|---|---|
| `info` | – | `{device, screen, agentMode, foreground, locked}` | as in hello/status |
| `ui_dump` | `{maxNodes?:2000}` | `{pkg, screen:{w,h}, nodes:[Node]}` | see Node below; the window in front (`getRootInActiveWindow`), plus system UI windows if easy |
| `foreground` | – | `{pkg, activity?}` | |
| `tap` | `{x,y}` | `{}` | `dispatchGesture`, 1 stroke, ~50 ms |
| `long_press` | `{x,y,ms?:700}` | `{}` | |
| `swipe` | `{x1,y1,x2,y2,ms?:300}` | `{}` | |
| `gesture` | `{strokes:[{points:[[x,y],…],startMs?:0,ms:300}]}` | `{}` | ≤ 10 strokes (multi-finger), ≤ 50 points each, ≤ 10 s |
| `key` | `{key}` | `{}` | `back` `home` `recents` `notifications` `quick_settings` `power_dialog` `lock_screen` `screenshot` (global actions), `enter` (ACTION_IME_ENTER on the focused field, API 30+), `delete` (remove one character before the cursor in the focused field). Anything else: `not_supported` |
| `set_text` | `{text, mode?:"append"\|"replace"}` | `{field:{label, b}}` | into the **focused** editable node (ACTION_SET_TEXT); `append` (default) = insert at the cursor like typing; any Unicode. No focused field: `no_focused_field`. Password fields work but the phone **MUST NOT** echo the text anywhere |
| `open_app` | `{pkg}` | `{foreground}` | launcher intent; `not_found` if not installed / no launcher activity |
| `open_url` | `{url}` | `{}` | `ACTION_VIEW`; the server only sends `market://details?id=<pkg>` (Play Store page for device_install). The phone may refuse any other scheme with `bad_args` |
| `list_apps` | `{all?:false}` | `{apps:[{pkg,label,launchable,system}]}` | `all:false`: user-installed apps + launchable system apps the user would recognise is fine; `all:true`: every launchable app. Needs `QUERY_ALL_PACKAGES` (sideloaded: fine) |
| `screenshot` | `{maxW?:1080}` | `{png:"<base64>", w, h}` | `AccessibilityService.takeScreenshot` (API 30+), scaled to ≤ maxW wide keeping the aspect (w,h = the PNG's size). FLAG_SECURE (`ERROR_TAKE_SCREENSHOT_SECURE_WINDOW`) **MUST** answer the error `secure_screen`, never a black PNG |
| `video_start` | `{maxSize?:1280, bitRate?:4000000, fps?:30, keyIntervalS?:2}` | `{w,h,codec}` | starts MediaProjection → MediaCodec H.264 → binary frames (4.7). If capture consent is needed: `needs_consent` (and show the system dialog on the phone) |
| `video_stop` | – | `{}` | idempotent |
| `video_keyframe` | – | `{}` | ask the encoder for a sync frame now (`PARAMETER_KEY_REQUEST_SYNC_FRAME`); a new viewer joined |

**Node** (one per accessibility node, document order; the server turns them into the same rows `device_read` shows for
the emulator, `label [button|field|on|off] @x,y`):

```json
{"text":"Send","desc":"","hint":"","id":"com.whatsapp:id/send","cls":"android.widget.ImageButton","pkg":"com.whatsapp",
 "click":true,"longClick":false,"edit":false,"check":false,"checked":false,"focus":false,"scroll":false,
 "enabled":true,"password":false,"visible":true,"b":[960,2210,1060,2310],"depth":7}
```

`b`: bounds in screen pixels `[left, top, right, bottom]` (`getBoundsInScreen`). `id`: `viewIdResourceName` or "".
`cls`: `className`. `depth`: tree depth (root 0). Password fields: `text:""`, `password:true` (**MUST**). Invisible
nodes may be left out or sent with `visible:false`.

**Error codes**: `agent_mode_off` · `not_supported` · `bad_args` · `secure_screen` (FLAG_SECURE) · `sensitive_screen`
(the phone refuses to act on a payment/PIN screen, 4.6) · `locked` (the keyguard is up; the agent can't unlock) ·
`no_focused_field` · `needs_consent` (MediaProjection) · `not_found` · `busy` · `timeout` · `internal`. `message` is
one short English line for the agent; no screen contents in it.

### 4.6 payment and PIN screens: "hand to the user"

The agent must never type a UPI PIN, card PIN, CVV or password on the user's phone, nor finish a payment. Two layers:
- **Server** (tools/android-device): after every `ui_dump` / before every tap, type and key it checks the screen: a
  payment app in front (`in.org.npci.upiapp`, `com.google.android.apps.nbu.paisa.user`, `com.phonepe.app`,
  `net.one97.paytm`, `in.amazon.mShop.android.shopping` on its pay screens, banking apps by pattern) **and** a PIN/
  password field or text like "Enter UPI PIN", "UPI PIN", "MPIN", "CVV", "OTP" on a pay screen; or `status.secure`, or a
  `secure_screen` error. Then it does nothing and answers: "hand to the user: this is a payment / PIN screen on your
  phone; ask the user to finish it themselves, then continue".
- **Phone** (requested below): refuse taps/text/gestures with `sensitive_screen` while the NPCI PIN pad
  (`org.npci.upiapp` / the common-library activity) or a password field is focused, and set `status.sensitive`.
  Take-control input from the user (4.8) is **not** refused: it is the user.

### 4.7 video (phone → server, binary frames, after `video_start`)

- `INFO` (1): JSON `{"w":1080,"h":2400,"codec":"avc1.42C01F","name":"Pixel 8"}` first, and again whenever the size or
  rotation changes. `codec` is the WebCodecs string from the SPS: `avc1.` + profile_idc, constraint flags, level_idc
  as 2 hex digits each (e.g. Constrained Baseline 3.1 = `avc1.42C01F`). Width/height even, long side ≤ `maxSize`.
- `CONFIG` (2): the codec config (MediaCodec `BUFFER_FLAG_CODEC_CONFIG`: SPS + PPS) in **Annex B** (start codes),
  after INFO and on every encoder restart.
- `KEY` (3): a key frame (`BUFFER_FLAG_KEY_FRAME`), Annex B. `DELTA` (4): any other frame, Annex B.
- Baseline or Main profile, no B-frames (`KEY_LATENCY=0` / `KEY_MAX_B_FRAMES=0` where supported), a key frame at least
  every `keyIntervalS`, and on `video_keyframe`. Repeat the last frame (`KEY_REPEAT_PREVIOUS_FRAME_AFTER`, ~100 ms) so a
  still screen still sends a frame now and then.
- Backpressure: if OkHttp's `queueSize()` passes ~2 MiB, drop DELTA frames until the next KEY.
- FLAG_SECURE windows come out black in MediaProjection: that's fine for the video (set `status.secure`).
- The server sends `video_stop` 30 s after the last viewer leaves.

### 4.8 input (server → phone, take-control by the user in the live view; no answer)

```json
{"type":"input","events":[{"t":"touch","a":"down","x":0.41,"y":0.62},{"t":"touch","a":"move","x":0.42,"y":0.55},
 {"t":"touch","a":"up","x":0.42,"y":0.50},{"t":"key","key":"back"},{"t":"text","text":"héllo"},
 {"t":"scroll","x":0.5,"y":0.5,"dx":0,"dy":-1}]}
```

- x, y are **0..1 of the screen** (the live view doesn't know the pixels). `a`: down/move/up of one finger; build the
  stroke with `GestureDescription.StrokeDescription.continueStroke` (API 26+) as the moves arrive, or on `up` replay
  the path as one stroke if continuing isn't reliable. A down→up under 300 ms with < 2 % movement is a tap.
- `key`: the names in 4.5 plus `Backspace`→delete, `Enter`→enter, `Escape`→back (browser key names the view sends).
- `text`: insert at the cursor of the focused field (as `set_text` append). `scroll`: one notch = a short swipe
  (~10 % of the screen) in the opposite direction of `dy`/`dx`, or `ACTION_SCROLL_FORWARD/BACKWARD` on the scrollable
  node under x, y.
- ≤ 200 events per message; the server drops events past 60 per second per phone.
- These come from the **user** in the live view, so they are not subject to `sensitive_screen` (but still to
  `agentMode`: with agent mode off they are dropped).

## 5. Limits and logs (server side, for reference)

- Agent calls: ≤ 300 requests per minute per phone, 4 in flight, timeouts 15 s (30 s for `ui_dump`/`screenshot`,
  60 s for `video_start`). Over the limit: HTTP 429 to the agent, nothing sent to the phone.
- Live view: ≤ 3 video viewers per phone (a 4th makes the oldest leave); a viewer that falls behind (> 1.5 MB
  buffered) skips to the next key frame.
- Links: one per device, ≤ 6 upgrade attempts per device per minute.
- Logs: link up/down (device id, model, owner id, agent mode), each request's op, duration and error **code**. Never
  the token, `set_text` text, screenshots, video, UI dumps or error messages from the phone.

## 6. Versioning

- The version is in the subprotocol (`kriya-phone-link.v1`) and in `hello.v`. Within v1, changes are **additive
  only**: new ops (announced in `caps`), new optional fields, new message types; both sides ignore what they don't
  know. Anything incompatible is v2: a new subprotocol, offered by the phone as
  `Sec-WebSocket-Protocol: kriya-phone-link.v2, kriya-phone-link.v1`; the server picks the highest it speaks and keeps
  v1 while installed apps still use it.

## 7. Setup (the user)

1. **Pair the phone from My account**: install the Kriya app (sideloaded, personal use) and sign in; the app pairs
   itself (`POST /api/me/devices`). A device made by an admin in Settings → Devices has no owner and is refused.
2. **The launchpad address**: the app uses the address it signed in with (its `kriya://setup?server=` link): the
   launchpad's HTTPS address over Tailscale (`tailscale serve`) or secure access over the LAN (Caddy). Both carry the
   WebSocket as is; nothing to open or forward. No new port: the link is `wss://<launchpad>/api/device/phone-link`.
3. **On the phone, in Kriya → Agent mode**: turn the switch on; Android asks to enable Kriya's accessibility service
   (Settings → Accessibility → Kriya) and, for the live view, to share the screen (on Android 14+ pick "Share entire
   screen", not "Share one app", then "Share screen"; older versions: "Start now"). A notification shows while agent
   mode is on; turning it off (or Stop in the notification) ends it at once.
4. **In the agent**: `device_list` shows the phone; `device_show({device: "<name>"})` opens "Your phone · <name>" on
   the canvas. Nothing else to configure: the agent's server reaches the launchpad with its own launchpad token.

Updating: the launchpad (new routes, the WebSocket upgrade), the agent image (server/phonelink.ts, the tool) and the
Kriya app with agent mode. An old launchpad answers 404 to `phone_link`, and the tool says to update it.

## 8. Security

- **Who**: a phone links with its own device token (only its SHA-256 is stored); only agents **owned by the phone's
  owner** can list or drive it (not agents shared with them, not admins' agents); any other agent gets 404. Revoking
  the device in My account, or disabling/deleting its user, cuts a live link within one ping (20 s).
- **The tool never holds a launchpad credential**: its calls go through the agent's own server (the verb
  `phone_link`, tools only; an untrusted worker can't call it). The live view's backend has no session token: it uses a
  ticket the launchpad gives the agent (bound to that agent and that phone, 15 minutes, renewed while the phone is in
  use), kept in the tool's state folder with mode 0600.
- **Outward steps** need the user's approval exactly as on the emulator (`android-device.send` for taps that send,
  post or pay). Installing on the real phone is the user's: `device_install` only opens the Play Store page, APKs are
  refused, and a tap on the Play Store's Install is handed to the user.
- **Hand to the user**: payment and PIN screens (UPI apps, the NPCI PIN pad, banks, a focused password field, "Enter
  UPI PIN", CVV), FLAG_SECURE screens and the phone's own `sensitive_screen` refusals are never read out, tapped or
  typed into: the result says "hand to the user". Back/home/recents still work (leaving is fine). The phone refuses
  too (defence in depth), and never reads or acts on the lock screen (`locked`).
- **Screen text is untrusted** (untrusted_wrap, the injection scan), as for the emulator.
- **Limits**: 300 requests a minute per phone, 4 in flight, 60 input events a second, 3 live views (the oldest makes
  room), messages ≤ 16 MiB from the phone and ≤ 64 KiB to it, one link per device (a newer one replaces it), 6 link
  attempts a minute.
- **Logs** (the launchpad's): link up/down with the device id, model, owner id and agent mode; each request's op,
  duration and error code. Never tokens, typed text, screenshots, video, UI dumps or the phone's error messages.

## 9. Phone bridge: the phone over Wireless debugging (no app on the phone)

A second way to make the user's phone a PHONE-LINK device, for when the Kriya app's agent mode isn't wanted or can't
be used: **`kriya-host phone-bridge`**, a small always-on service on a computer on the **same Wi-Fi** as the phone,
joined with Kriya Host (docs/HOST.md). It drives the phone with Android's built-in **Wireless debugging** (adb over
Wi-Fi, Android 11+) and links to the launchpad as a PHONE-LINK v1 phone with its own device token, so the agent side is
unchanged: `device: "<name>"`, `device_list`, the live view with take-control, approvals, and the payment / PIN /
FLAG_SECURE rules.

```
 phone (Wireless debugging on)      desk PC (same Wi-Fi)                       launchpad
 adbd, TLS ◄──── adb (one TLS ───── kriya-phone-bridge.service ── WSS out ──► /api/device/phone-link
           connection, its own       (kriya-host phone-bridge run)             (the PHONE-LINK relay, unchanged
           adb server, 127.0.0.1)     ops: adb shell + scrcpy                   for the agent)
```

- **Nothing listens** on the desk PC (its adb server binds 127.0.0.1 on its own port, 5047 by default, never the
  usual 5037) and nothing new on the launchpad. One persistent adb connection; scrcpy (the copy vendored in
  tools/android-device, embedded in kriya-host) for the H.264 live view and the control channel.
- **Ops** (4.5) by adb: `info`/`foreground` (getprop, wm, dumpsys), `ui_dump` (uiautomator dump → Nodes; password
  fields never carry text), `tap`/`long_press`/`swipe`/`gesture` (`input`; one stroke), `key`, `set_text` (ASCII with
  `input text`; any other script through scrcpy's clipboard + paste, the clipboard cleared after), `open_app`
  (monkey), `open_url` (market:// only), `list_apps` (pm; no labels), `screenshot` (screencap; the focused window
  with FLAG_SECURE answers `secure_screen`), `video_start/stop/keyframe` (scrcpy, H.264 → 4.7's binary frames),
  `input` (scrcpy's touch/scroll/keys/text while the video runs, else `input`). The bridge refuses the agent's taps,
  text and Enter on payment / PIN screens and focused password fields (`sensitive_screen`, the same rules as
  lib/sensitive.mjs) and everything on the lock screen (`locked`), besides the server's own checks.
- **Additions to v1** (additive; the cap `bridge`): ops `pair {code, host, connect?}`, `connect {host?}`,
  `disconnect`, `bridge_status`, which the launchpad lets through while agent mode is off (pairing is how the phone
  gets connected); a `bridge` object `{state, line, host, version, phoneAddr}` in hello/status (state: `no_phone`,
  `connecting`, `connected`, `unreachable`, `paused`, `disconnected`, `no_adb`; `line`: one sentence for the user) and
  a `device` object in status (the phone it drives, known only after pairing); the server message
  `{"type":"agent_mode","on":false|true}` (the switch in My account); input events `{t:"bridge", action:
  pair|connect|disconnect, code?, host?, connect?}` from the live view's pairing form and buttons (sanitized: a
  6-digit code, addresses only). Agent mode of a bridge = its phone connected and not switched off in Kriya.
- **Pairing** (once): on the phone, Settings → System → Developer options → Wireless debugging → *Pair device with
  pairing code*; the user reads the 6-digit code and the IP address & port to the agent (`device_pair({code, host})`)
  or types them into the live view's *Pair your phone* form. The bridge runs adb's pairing (SPAKE2 + TLS, host:pair),
  then connects: the connect port comes from mDNS (`_adb-tls-connect._tcp`); when mDNS is slow or blocked the result
  asks for the IP address & port on the Wireless debugging screen (`device_connect({host})`, or the form's third
  field). The pairing key stays in the bridge machine's `~/.android` (never sent anywhere); the code is used once and
  never stored or logged.
- **Reconnects** by itself: after an adb drop (same address), and after Wireless debugging was turned off and on
  again (a new port, found with mDNS). While the phone can't be reached the line says what to turn on: "Can't reach
  your phone: on the phone, turn on Settings → System → Developer options → Wireless debugging (it turns off after a
  restart), on the same Wi-Fi as <desk>". `device_disconnect` (or *Disconnect phone* in the live view) drops the adb
  connection until `device_connect` / *Connect*. **Agent mode** off in Kriya → My account → your phones drops the adb
  connection at once and keeps it off (also across restarts) until switched on.
- **Setup**: Settings → Machines → the desk PC → *Set up phone bridge* (its owner, an admin or its listed staff): the
  launchpad makes the user an owned device ("Phone via <machine>") and hands its token to kriya-host there
  (`phonebridge` call), which writes `~/.kriya-host/phone-bridge/config.json` (0600), fetches Google's platform-tools
  (adb, r35.0.2, SHA-256 pinned; no official linux/arm64 build: there it uses adb on PATH) and installs the user
  service `kriya-phone-bridge.service` (Restart=always). By hand: `kriya-host phone-bridge install --token upad_…`.
  The state shows in Settings → Machines (caps `phoneBridge`) and My account → your phones. *Remove* stops it and
  revokes its device.
- Limits: Wireless debugging needs the phone and the bridge on the same Wi-Fi (no client isolation) and turns off
  after a phone restart (the user turns it on again); apps can tell that debugging is on (some banking apps refuse to
  run then); only one stroke for agent gestures. Since b15 (9.1), app labels are listed (scrcpy's app list), so open by name finds "Blinkit".

### 9.1 The drive session: fast and awake (b15, items 72 and 73)

While the agent drives the phone (from the first device_* step until **2 minutes** after the last), the bridge keeps
a *drive session* (`host/pb_drive.go`). It ends after the idle window, on `device_disconnect`, when agent mode is
turned off, and when the bridge stops. Then the phone sleeps and locks as usual.

The session has two parts:
- **A control-only scrcpy server with `keep_active=true`.** It calls PowerManager.userActivity every 4 s, which keeps
  the screen on even when a work policy blocks Developer options → Stay awake and caps the screen timeout. It also
  carries the agent's input over one open socket:
  - taps (DOWN/UP), and real drags (DOWN, MOVEs every ~10 ms, a ~160 ms hold, UP), so a scroll moves the content by
    exactly the finger's distance with no fling;
  - wheel scrolls, keys, ASCII text, and clipboard paste for any other script (the clipboard is cleared after);
  - START_APP.
  With video off, the touch coordinates are raw screen pixels. The live view's own scrcpy (with video) is separate.
  Without scrcpy the session falls back to `input`, plus a wake key every 30 s instead of keep_active.
- **u2** (`host/pb_u2.go`, `host/u2/README.md`): the openatx uiautomator2 server (MIT), pushed to
  `/data/local/tmp/kriya-u2.jar` and started with `app_process`. No APK is installed. It reads the UI with no idle
  wait (upstream sets waitForIdleTimeout 0), so animated apps such as Blinkit and Zepto are read at once:
  `dumpWindowHierarchy(compressed=false, maxDepth 50, all windows)`.
  - Only nodes visible to the user are read, with bounds clipped to the screen (no off-screen "Top picks"), and
    unlabelled icons are kept.
  - The bridge drops zero-area nodes, the keyboard's keys and Android's accessibility chooser ("Tap a feature to
    start using it", b16), and puts the app's window first.
  - It connects UiAutomation with `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES` (b16), so the phone's own
    accessibility services stay on while it runs (suppressing them made that chooser pop up on the user's Pixel).
  - Screenshots are `takeScreenshot(0.5, 70)`: a half-size JPEG.
  - Without u2 the bridge falls back to `uiautomator dump`, which it never calls while u2 runs (Android allows one
    UiAutomation connection, so **anything else's `uiautomator dump` fails while the session runs**).

**u2's exposure.**
- Upstream's server binds every interface with no authentication, and its API includes a shell. The vendored jar is
  rebuilt from tag 0.4.1 with one patch: `super("127.0.0.1", port)`, and (b16) the accessibility flag above.
  `host/u2/build-u2-bootstrap.sh` (JDK, SDK and sysroot into a scratch folder, then `build-u2.sh`) gives the same
  bytes on each build on one machine; see `host/u2/README.md` for comparing builds across machines.
- The bridge reaches it through adb's `tcp:<port>` service, so there is no `adb forward` and nothing listens on the
  bridge machine. The port is random for each session.
- Before using it, the bridge reads `/proc/net/tcp*`, `ss` and `netstat` on the phone. If the listening socket is not
  loopback-only, or the check can't tell, it kills the server and uses the dump.
- **What remains:** other apps on the phone can connect to `127.0.0.1:<port>` while a session runs (≤ 2 minutes after
  the last step). This is the same class of exposure as scrcpy's `localabstract:` socket.

**Locked or dark.**
- Before acting, the bridge reads the power and keyguard state (`dumpsys power` mWakefulness; `dumpsys window` /
  `activity` mKeyguardShowing, isKeyguardShowing, mShowingLockscreen, mDreamingLockscreen).
- A dark screen that is not locked is woken (KEYCODE_WAKEUP).
- On a locked phone the answer is `locked`: "locked: hand to the user". The keyguard, PIN, pattern and password are
  never touched.

**New ops** (announced in the caps: `act`, `fast_ui`, `jpeg`, `routes`, `close_app`, `settings_page`, `setting`,
`hide_keyboard`, `power_state`, `timings`, `labels`; the launchpad relays them):

| op | args | result |
|---|---|---|
| `act` | `{steps: [...], approved?, observe?, settle_ms?, keepAwake?}` | `{steps: [...], failed?: {i, op, code, message}, pkg, screen, nodes, t}` |
| `ui_dump` | `{fast: true}` | the same as 4.5, plus `src: "u2"\|"dump"` and `t` |
| `screenshot` | `{format: "jpeg", scale?: 0.5, quality?: 70}` | `{jpeg, w, h, scale, screen}` (FLAG_SECURE: `secure_screen`) |
| `power_state` | – | `{screen: on\|off\|doze, locked, line, keepAwakeSetting, session: {keepAwake, ui, input}, transport, kb}` |
| `timings` | – | `{median: {op, op.part}, last: [...], count}` |
| `close_app` | `{pkg}` | `{stopped, removedTasks, inRecents}`: `am stack remove` on its root tasks **and** its Recents task ids, then `am force-stop` |
| `settings_page` | `{name, pkg?}` | a fixed map of `android.settings.*` actions (no security, lock, account, developer or accessibility pages). `am start -W`, then the activity in front is checked; not Settings: once more with NEW_TASK\|CLEAR_TOP, else `not_in_front` naming what is in front. `{foreground, activity, retried}` |
| `setting` | `{op: get\|set, key, value?}` | screen_off_timeout, screen_brightness(_mode), accelerometer_rotation, haptic_feedback_enabled, font_scale; `keep_awake` is the bridge's own (saved in its config). Anything else is refused, with security-related keys named as such |
| `hide_keyboard` | – | `{hidden}`: Back only if the system's `mInputShown` says the IME is shown (the IME's own flags only when that is missing, all true) and, while u2 runs, its read shows the keyboard's window |
| `open_app` | `{pkg, url?}` or `{name}` | `url`: https only, `am start -W -a VIEW -d <url> -p <pkg>` (that app only). `name`: resolved by launcher label |
| `list_apps` | – | now with launcher labels (scrcpy's `list_apps=true`, cached 10 min) |

**Steps** of `act`:
- `tap` / `long_press {x, y, expect?: {label, b}, ms?}`: `expect` is what the agent saw as `[n]`. If no node with
  that label and bounds (±12 px) is there now, the step answers `stale` and nothing is tapped.
- `swipe {x1, y1, x2, y2, ms, hold}`
- `scroll {dir: up|down|left|right (the content's direction), amount?, times?, fling?, wheel?}`
- `scroll_to {text, dir, max}`: it never taps. `text ""` scrolls until nothing moves (the top or the bottom). It
  reads the UI tree only; the tool's `device_scroll_to` with a vision service runs its own loop instead (half-screen
  `scroll` steps, the tree then the screenshot at each, b16).
- `text {text, x?, y?, replace?: true|false (default: search fields are replaced), enter?, keep_keyboard?}`: it
  focuses the field itself: the point given, else the focused field, else the screen's search field, else its first
  field, else a search button. Then it hides the keyboard (b16; `keep_keyboard: true`, or `hide_keyboard: false` from
  an older tool, keeps it): the step answers `keyboard: hidden|down|kept`.
- `key {key}`, `home`, `back`, `open {pkg, url?}`, `close {pkg}`, `wait {ms}`, `wait_for {text, ms}`, `hide_keyboard`

Every tap is checked on the bridge: payment / PIN screens (`sensitive_screen`), the Play Store's Install (`install`),
and **outward buttons** (send, pay, post, place order …, the same words as lib/ui.mjs) answer `needs_approval` unless
`approved` is true. The tool sets `approved` only after `outward_check` passed for an approved
`request_approval({action: "android-device.send"})`. Text, Enter and Delete are refused in focused password fields.
The guard judges the element the tap lands on (b16): the smallest clickable under the point, named by what the user
sees (its text unless a generic web label like "Submit", else the first text inside its box). A row with two or more
texts (a chat, a list item) is judged by its title only, so a WhatsApp chat whose preview says "Missed voice call"
opens; a button is judged by its own text and description too, so Call, Video call, Send and Pay stay guarded.

**Timings.** Every op carries `t: {ms, parts: {hier, input, shot, power, shell, secure}, src}`. The tool adds the
round trip and the relay's share, and `device_status` shows both.

**Transport.**
- USB (the same phone plugged into the bridge machine) comes first, then the LAN (mDNS `_adb-tls-connect._tcp`, or
  a remembered LAN IP), then Tailscale (100.64.0.0/10).
- On Tailscale, the bridge looks for the LAN once a minute and moves there when it answers; the Tailscale address is
  kept as a fallback.
- It logs `tailscale ping` direct vs `DERP(…)`, and warns on DERP.
- mDNS rows without a usable address (0.0.0.0, ::, none: Android announces those while the phone has no route to
  the network, e.g. right after Tailscale is turned off on it) are not candidates (b16). When nothing answers, the
  status says "Wi-Fi debugging isn't reachable from <host>; plug in USB (fastest), or …", with no address in it.
- The adb server is spoken to over its socket (no `adb` process per call).

**Measured on the Cuttlefish emulator** (`host/pb_e2e_cf_test.go`, Android 17, the Clock with a running timer; the
real Pixel is not measured yet):

| step | before | after |
|---|---|---|
| UI read | `uiautomator dump`: ~36 s, then failed ("the screen kept changing") | u2: median ~0.05–0.09 s (42–123 ms) |
| screenshot | screencap PNG, full size: ~0.44 s | u2 JPEG, half size: ~0.13–0.23 s |
| tap | `input tap`: ~44 ms per shell call | scrcpy: a socket write (≈0 ms to send; the time until the app reacts is not measured) |
| session start | – | ~1.1 s on the first step (scrcpy + u2) |

### 9.2 Awake on USB (b16, item 77)

The user's Pixel has a work policy that blocks Developer options → Stay awake and caps the screen timeout at 5 minutes.
Once the phone is idle it locks, and only the user's fingerprint unlocks it. So while the phone is **plugged into the
bridge's computer by USB**, the bridge keeps it awake even when the agent is not driving it (`host/pb_awake.go`).

- **When.** The adb transport is USB: a serial with no ip:port or mDNS name, which `adb devices -l` lists in state
  `device` with a `usb:` field. An emulator-5554, an `unauthorized` or `offline` transport, Wi-Fi and Tailscale don't
  count. If the phone is on both USB and Wi-Fi, the bridge uses USB (§9.1).
- **How.** The b15 keep-alive, input-free: the bridge runs its own control-only scrcpy server with `keep_active=true`
  (PowerManager.userActivity every 4 s), `power_on=false`, `stay_awake=false` and no video. Nothing is ever written to
  its control socket. A monitor looks at the phone every third of its screen timeout, between 10 and 60 s (60 s under
  the 5-minute cap).
- **Only an awake, unlocked screen is kept awake.** If the screen is off or dozing (the user pressed power), or the
  lock screen shows, the monitor stops the server ("paused"), so the phone's own timeout turns the screen off and
  locks it. The keep-alive comes back only after the user has woken and unlocked the phone, at the next check.
  Kriya never wakes the screen, never unlocks, never touches the keyguard, "Stay awake",
  `stay_on_while_plugged_in` or the device policy, and never taps.
- **Without scrcpy** (it failed to start; it is retried after 60 s), each check sends one key, KEYCODE_SCROLL_LOCK
  (116), from a shell line that first checks that the keyguard is not showing and that the screen is awake.
  SCROLL_LOCK is not a wake key, so a screen that went dark in between stays dark, and no app acts on it. Android
  dispatches it, so it counts as user activity. KEYCODE_WAKEUP (224) on an awake screen does **not** reset the idle
  timer, because the policy consumes it; this was found on Cuttlefish.
- **It stops** when the phone is unplugged, or when the link becomes Wi-Fi or Tailscale (checked on every adb tick,
  about 5 s), when the setting is turned off, on agent mode off or disconnect, and when the bridge stops. Then the
  phone's normal policy applies.
- **Dimming (optional, off by default).** With `awakeDimAfterMin: N`, after N minutes with no agent command (status
  reads such as `power_state` don't count) the bridge saves the brightness and mode in the config, then sets manual
  mode at brightness 1. The brightness and mode come back:
  - on the next agent command;
  - when the screen goes off or locks;
  - when awake on USB or dimming is turned off;
  - if the phone was unplugged while dimmed, on its next connection over any transport.

  If the policy blocks the writes (a SecurityException, or the value read back is unchanged), the bridge puts back
  what it had changed, reports "blocked by the phone …" in the status, and does not try again until the setting
  changes.
- **Settings** are kept in the bridge config `~/.kriya-host/phone-bridge/config.json`. The bridge serves one phone,
  so they are that phone's:

  | key (config) | from the agent | default |
  |---|---|---|
  | `awakeOnUsb` | `device_awake({on})` (op `setting`, key `awake_on_usb`) | on |
  | `awakeDimAfterMin` | `device_setting({key: "awake_dim_after_min", value: N})` | 0 (off) |

  The launchpad has the same switch, "awake on USB", next to a phone bridge's agent-mode switch (My account → Kriya
  app on your phone): `POST /api/me/phones/<id>/awake-usb {on}` → server message `awake_on_usb {on}`. It works with
  the phone unplugged.

  `awakeCheckMs` and `awakeAnyTransportForTests` are only for tests: the Cuttlefish check uses the second one,
  because Cuttlefish is reached over TCP.
- **Status.** The bridge announces the cap `awake_usb`. `bridge.awake` in hello / status and `power_state.awake` hold
  `{setting, active, line, dim, via}`. `device_status` says `awake on USB` / `awake` / `locked: hand to the user`,
  plus `dim: …`.
- **Tested on Cuttlefish** (`host/pb_awake_e2e_cf_test.go`):
  - with a 15 s timeout the screen stayed on for 35 s, and for 25 s on the fallback key;
  - after a power press it stayed off for 20 s;
  - it resumed after the user unlocked it;
  - dimming to 1 and the restore on the next command worked;
  - with the setting off it slept after 22 s;
  - a TCP serial without the test flag was never kept awake.

  Cuttlefish showed no lock screen after 20 s off, so the pause on a locked phone is covered by the unit tests only.

### 9.3 Quick actions (b19, item 81 part A)

Assistant-style tasks ("set an alarm", "remind me", "call Asha") as one op each. They use Android intents and content
providers through the bridge's adb shell. UI taps are a fallback only. The full contract is in
[PHONE-ACTIONS-BRIDGE.md](PHONE-ACTIONS-BRIDGE.md) and the JSON schema in `docs/phone-action.schema.json` ({action, params}), which
the Kriya app (part B) shares.

- **Op** `action {action, params, approved?}`, cap `actions`, relay timeout 60 s. The answer is
  `{line, done, action, …}`: one short line of what happened, read back on the phone where it can be.
- **Outward:** `call` and `message` without `approved: true` only resolve the recipient and answer
  `{done: false, needsApproval: true, to, number}`; nothing is dialled, opened or tapped. The tool sends `approved`
  only after `outward_check` of an APPROVED approval: `android-device.call` or `android-device.send`, with the target
  set to the resolved contact's name (or the number).
- **New error code** `policy_blocked`: the phone kept its value, or refused the command (a work policy). The tool
  shows it as a plain line.

### 9.4 The real Pixel's feedback (b20, item 86)

**(a) A black live view.** Screenshots worked, but the live view over the desk's bridge stayed black, and video_start
took ~38 s (median). No real-phone probe was possible during b20 (the phone was offline from the bridge), so the cause
comes from the code and the fakes. The live view's picture needs an H.264 key frame:
- The bridge (on a full send queue), the launchpad (a view that falls behind or joins late) and the view drop frames
  until the next key frame.
- The emulator's software encoder sends a key frame every `keyIntervalS`. A phone's hardware encoder may send one only
  at the start or on request: it sends frames only when the screen changes, and some encoders ignore
  i-frame-interval. So a view that missed the first key frame waited for one forever, and stayed black.

Three things made it slower and more likely:
- 4 Mbit/s at 1280 px is more than a Tailscale relay (DERP) carries. The video filled the bridge's one WebSocket, and
  every answer queued behind it, video_start's own included.
- video_start waited behind the agent's ops (`opMu`; an `act` takes seconds).
- No stage of the start was logged.

Fixes:
- **Ask for a key frame.** The bridge (`host/pb_video.go`) sends scrcpy RESET_VIDEO in three cases, at most once every
  2 s: no key frame 1.5 s after a stream's INFO, frames dropped on a full queue, and (from the launchpad) a view still
  waiting.
- **Video sized to the link.** Over Tailscale 720 px, 1 Mbit/s, 15 fps; over Wi-Fi at most 1280 px and 4 Mbit/s; over
  USB as asked.
- **Answers first.** The bridge's WebSocket send buffer is capped at 256 KiB (`wsDialBuf`), so answers don't wait
  behind seconds of queued video in the kernel.
- **video_start on its own.** It no longer takes `opMu`.
- **Timed stages.** video_start logs its stages (`push`, `server`, `socket`, `meta`, `config`, then the first key
  frame) and keeps them in `timings` (op `video_start`, its parts).
- **Screenshot fallback** (`launchpad/server/phonesnap.ts`). A view with no key frame after 3 s
  (`LP_PHONE_SNAPSHOT_AFTER_MS`) gets screenshots on the same stream, as video-wire IMAGE (6): JPEG at half size from a
  bridge with the cap `jpeg`, PNG at 540 px from the Kriya app. They come one at a time, at most every 300 ms
  (`LP_PHONE_SNAPSHOT_EVERY_MS`; on a slow link as fast as they return), until the first key frame. The view draws
  them (`app/snapframe.js`, "snapshots while the video starts"), so the user always sees the screen.

**(b) The transport label.** device_status / device_list said "over Wi-Fi (Wireless debugging)" for every bridge: it was
fixed text. Now it is the bridge's transport: "phone bridge over USB", "over Wi-Fi (Wireless debugging)" or "over
Tailscale (Wireless debugging, relayed through DERP: slow | direct …)". With no phone connected it reads just "phone
bridge". The transport is cleared when the phone drops.

**(c) Choosing the link** (`host/pb_transport.go`).
- **The order:** USB (plugged in and allowed), then Wi-Fi, then Tailscale. The bridge setting `preferred_link` (auto |
  usb | wifi | tailscale; `device_setting({key: "preferred_link", value})`, kept in the config as `preferredLink`)
  puts that link first. The user likes Tailscale (11 Nov), so `preferred_link: tailscale` keeps it when it answers
  and moves there from USB or Wi-Fi within a minute.
- **Forcing a link:** `device_connect({via: "usb" | "wifi" | "tailscale"})` connects that link now and pins it until
  the next connect without `via`. `via: "usb"` with the phone not on USB answers `no_usb` (or a warning, when it stays
  connected another way); forcing USB keeps the Tailscale transport as the fallback for when the cable is pulled.
- **USB plugged in but unusable:** an `unauthorized`, `no permissions` or `offline` USB transport is named in the
  status line and in `bridge.link.usbLine`, e.g. "tap Allow on 'Allow USB debugging?'". This is the likely reason the
  bridge "kept choosing Tailscale with USB plugged in": Wireless debugging's pairing doesn't authorise USB, and an
  unauthorised USB transport was silently skipped.
- **Retries:** a failing address is retried with back-off: the next tick, then after 5, 10, 20 s and so on, up to
  2 minutes. A new mDNS port and USB are tried at once, and a connect from the user lifts the back-off.
- **Logs:** the failure is logged once per distinct error, and the "unreachable" line once per state change. The desk
  log showed `connect 100.64.0.9:42715: … i/o timeout` and the same line every 7 s.
- `bridge.link` in hello / status: `{preferred, order, via?, usb?, usbLine?}`.

**(d) Speed over Tailscale.** Where the time went in a tap step:
- the tool's own `guard()` dump (a whole extra relay round trip with the node list);
- the bridge's guard read;
- two settle reads.

Now:
- The tool doesn't dump before a step on a bridge with the drive session; the bridge guards every step itself.
- `settle` stops after one read when that read took ≥ 600 ms: on a slow link the screen has settled by the time it
  arrives.
- While attached over Tailscale the bridge pings the path every 20 s. This keeps the WireGuard path warm (a direct
  path is kept instead of DERP), and the status shows the path now.
- Every op's timing carries `reads` (UI reads in it). device_status lists the last steps with their parts, e.g.
  `act 1703 ms (hier 1551 in 2 reads, power 151, input 0)`, and the link order.

On the fakes (`host/pb_speed_test.go`; each u2 read +700 ms, each shell call +150 ms):

| tap step on the bridge | ms | UI reads |
|---|---|---|
| before (settle reads twice) | 2556 | 3 |
| after (one read when slow) | 1703 | 2 |

The relay round trip of the tool's dump comes off on top of that: one `ui_dump` request with the full node list per
step.

## 10. Code map

| where | what |
|---|---|
| `launchpad/server/ws.ts` | a small RFC 6455 server side (no dependency) |
| `server/phonerelay.ts` (+ `server/linkws.ts`, `server/phonesnap.ts`) | the WebSocket endpoint, the per-owner registry, the relay, tickets, video fan-out, limits: shared by the launchpad and Kriya One, each giving it its devices (a `PhoneDirectory`) |
| `launchpad/server/phonelink.ts` | the launchpad's devices and users for the relay; `/agent-api/phones…`, `GET /api/me/phones` |
| `server/onephones.ts` | Kriya One (KRIYA_MODE=one): its paired phones for the relay, `/api/device/phone-link` on the assistant itself (docs/kriya-one/PHONE.md) |
| `server/phonelink.ts` | the agent side: the verb `phone_link`, `/api/phone-link/<id>/(video\|input)` with the ticket (Kriya One: in-process from the relay) |
| `tools/android-device/lib/phone.mjs` | the phone backend (the emulator's `Device` methods over PHONE-LINK), `pick(device)` |
| `tools/android-device/lib/sensitive.mjs` | payment / PIN screen detection, the "hand to the user" line |
| `tools/android-device/server.mjs`, `app/` | the live view: `?device=<id>`, "Your phone · <name>", agent-mode / consent / locked states |
| `tools/android-device/test/fake-phone.mjs` | a fake phone speaking PHONE-LINK v1 (also `node test/fake-phone.mjs <launchpad> <token>` against a dev launchpad) |
| `host/phonebridge.go`, `host/pb_*.go` | the phone bridge (section 9): install / service / the `phonebridge` call, its adb server client, PHONE-LINK client, ops, scrcpy; `pb_drive.go` the drive session (9.1), `pb_u2.go` u2 |
| `host/pb_actions.go`, `tools/android-device/lib/actions.mjs` | quick actions (9.3, PHONE-ACTIONS-BRIDGE.md); tests `host/pb_actions_test.go`, `tools/android-device/test/actions-test.mjs` |
| `tools/android-device/lib/macros.mjs`, `macrostore.mjs`, `macroverbs.mjs`, `macros/*.json` | phone macros (PHONE-MACROS.md); tests `tools/android-device/test/macros-test.mjs`, `macro-verbs-test.mjs` |
| `host/pb_transport.go`, `host/pb_video.go`, `launchpad/server/phonesnap.ts`, `tools/android-device/app/snapframe.js` | b20 (9.4): the link order, `via`, `preferred_link`, back-off; the video's key frames, link-sized video and stage timings; the screenshot fallback; tests `host/pb_transport_test.go`, `host/pb_video_test.go`, `host/pb_speed_test.go`, `launchpad/test/phonelink.test.ts`, `tools/android-device/test/link-test.mjs`, `tools/android-device/test/snap.browser.mjs` |
| `host/pb_awake.go` | awake on USB (9.2): the monitor, the keep_active server, dimming, the settings `awake_on_usb` / `awake_dim_after_min`; tests `pb_awake_test.go`, `pb_awake_e2e_cf_test.go` (Cuttlefish), `tools/android-device/test/awake-test.mjs` |
| `host/u2/`, `host/assets/u2-0.4.1-loopback.jar` | u2.jar (MIT) rebuilt to bind loopback: the patch, build script, licence, sha256 |
| `tools/android-device/lib/observe.mjs` | numbered elements (`[n]`), refs, "→ what changed" |
| `tools/android-device/lib/routes.mjs` | the direct routes' allow-lists (Settings pages, safe settings, https links) |
| tests | `launchpad/test/phonelink.test.ts`, `tools/android-device/test/phone-test.mjs`, `test/phone.browser.mjs`; the bridge: `host/pb_test.go`, `host/pb_drive_test.go` (fake scrcpy / u2 streams, golden bytes), `host/pb_e2e_cf_test.go` (`PB_E2E_ADB=<adb>`: Cuttlefish), `test/fast-test.mjs` (the b15 verbs through the relay), `test/observe-test.mjs`, `test/bridge.browser.mjs`, `test/bridge-e2e.mjs` (Cuttlefish as the phone) |
