# Android Device

An Android phone (Cuttlefish on the host) that the assistant drives step by step, with its screen live on the canvas;
and, with `device: "<id or name>"`, the user's own phone through the Kriya app's agent mode (the phone link,
[docs/PHONE-LINK.md](../../docs/PHONE-LINK.md)).
The design, the setup (host helper, ports 6520 and 6580, token), the measurements and the Google Play findings are in
[docs/APP-CANVAS.md](../../docs/APP-CANVAS.md).

```
node mcp.mjs                       # the MCP server (upa runs it)
PORT=8240 ANDROID_ADB=127.0.0.1:6520 node server.mjs    # the canvas app backend, standalone: http://127.0.0.1:8240/
node host/android-helper.mjs       # ON THE HOST: start/stop/status for the agent (port 6580, token in ~/.config/kriya-android-helper/)
```

Environment (manifest `env` gives the defaults for an agent container):
- `ANDROID_ADB`: the phone's adb, default `host.docker.internal:6520`;
- `ANDROID_HELPER_URL` (default `http://host.docker.internal:6580`) and the secret `ANDROID_HELPER_TOKEN`;
- `ANDROID_DEVICE_STATE`: the tool's state folder (default `$UPA_HOME/tool-data/android-device`, or `state/` without UPA_HOME: the adb key, screenshots, the live-view markers,
  the grounding choice);
- the vision services: `UPA_SERVICE_VISION_LIST` / `UPA_SERVICE_VISION_URL` from the agent server, or `LOCATE_URL`.

**Review mode keys (item 85).** With the live view reviewed in the agent panel (review mode, or the panel full
screen), the panel's ↑ ↓ (a short swipe, 18% of the screen) and PageUp / PageDown (about a screen, 75%) scroll inside
the phone; the clicker's ▲ ▼ too. ← → are untouched; keys the clicker map binds to other actions stay the clicker's.
The panel (`web/phonekeys.js`) posts `{upa:'phone-scroll', dir, amount}` to the view; `app/keyscroll.js` sends the
swipe as touch down / move / up in 0..1 through `api/input`, centred and clear of the bars, resting before it lifts so
Android doesn't fling. The status line shows "↑↓ PgUp/PgDn scroll the phone" while it is on; Settings → Clicker →
Phone scroll keys turns it off. Tests: `test/keyscroll-test.mjs` (geometry, runner, messages) and
`test/phonekeys.browser.mjs` (the real panel in review mode → the fake phone; `node test/phonekeys.browser.mjs [out-dir]`
writes light, dark and phone-width screenshots). Details: docs/APP-CANVAS.md.

The user's phone can also come through a **phone bridge** (kriya-host phone-bridge on a computer on the phone's Wi-Fi,
Android's Wireless debugging; docs/PHONE-LINK.md section 9): `device_pair` / `device_connect` / `device_disconnect`,
and the live view's *Pair your phone* form, *Connect* and *Disconnect phone*.

**Fast driving on a phone bridge (b15, docs/PHONE-LINK.md §9.1).**
- `device_read` shows numbered elements (`[12] button "Add" @x,y · in: card "…"`, lib/observe.mjs).
- `device_tap` / `device_type` / `device_act` take "[n]", refused if the screen changed. Results end with "→ what
  changed".
- `device_act({steps: [...]})` runs a batch on the bridge in one request.
- `device_scroll_to` never taps. `device_type` focuses the field itself and replaces a search box by default.
- Direct routes: `device_home`, `device_close`, `device_settings_page`, `device_setting`, `device_hide_keyboard`, and
  `device_open(app, url?)`.
- Screenshots are half-size JPEGs (`full: true` for a PNG).
- `device_status` shows awake / locked / screen off, the keep-alive, the UI source (u2 or the dump), the transport and
  the speed.
- `ANDROID_PHONE_KEEP_AWAKE=off` (manifest env, the org's) turns the keep-alive off for every phone;
  `device_setting({key: "keep_awake", value: "off"})` turns it off for one phone (the user's, kept on the bridge).
- The emulator and Kriya-app phones get the numbered rows and [n] (the tool re-reads the screen to check that the
  element is still there). The routes run on the emulator by adb; a Kriya-app phone has home only (hiding the
  keyboard needs the bridge, which checks it is up first).

**Batch 16 (item 75, the first real-Pixel session).**
- `device_type` and type steps in `device_act` batches hide the keyboard after typing (after Enter too), so the
  results get the whole screen; the line says "keyboard hidden". `keep_keyboard: true` keeps it up.
- `device_hide_keyboard` presses Back only when the keyboard is really up: the system's `mInputShown` (not the IME's
  own flags, which stayed true in WhatsApp) and, on a bridge, u2 seeing the keyboard's window. A Back with no keyboard
  up closed the chat.
- `device_scroll_to` on a bridge with a vision service (lib/act.mjs `scrollToSeeing`): half-screen steps; at each,
  the UI text first, then the screenshot through the grounding service (find only, never a tap); it stops on the
  first match and returns its x, y. A web view's "Add to cart" that is not in the UI tree is found instead of
  scrolled past. Without a vision service, as before (the bridge's tree-only scroll_to).
- Taps are named by what the user sees ("Add to cart", not the tree's "Submit"), and the send guard judges the
  element the tap lands on: the smallest clickable there, a list row by its title (a WhatsApp chat whose preview
  says "Missed voice call" opens the chat), a button by its own labels (Call, Video call, Send, Pay stay guarded).
- Android's accessibility chooser ("Tap a feature to start using it") is left out of reads, numbering and "what
  changed"; the bridge's u2 no longer suppresses the phone's accessibility services, which made it pop up.
- `device_settings_page` checks the page came to the front (once more with NEW_TASK|CLEAR_TOP, else it says so).

**Awake on USB (b16, item 77; docs/PHONE-LINK.md §9.2).** While the phone is plugged into the bridge's computer by USB
(an adb serial, never ip:port) and its screen is on and unlocked, the bridge keeps it from timing out, with the same
keep-alive as the drive session (scrcpy keep_active, no input). It never wakes a dark screen, never unlocks, and
pauses on the lock screen; unplugged or on Wi-Fi, the phone's own timeout and lock apply.
- `device_awake({on})` turns it on / off for this phone (kept on the bridge; default on); `device_awake()` reads it.
  The launchpad has the same switch ("awake on USB") next to the phone's agent-mode switch.
- `device_setting({key: "awake_dim_after_min", value: N})` dims the phone to the minimum after N minutes with no
  command (0: off, the default); the next command restores the brightness. A work policy that blocks it is reported.
- `device_status` says `awake on USB` / `awake` / `locked` (and `dim: …`).

**Ready before input (b23, item 95; host/pb_ready.go).** On the real phone first letters were lost ("Chinu" →
"hinu", WhatsApp search "Home" → "me"), text went into the previously focused field, and a tap by text right after
device_open landed on the app still in front.
- Typing (device_type, `type` steps, macro type steps) waits for the focus on the target field (with `[n]`: the field
  there, not the one focused before) and for the keyboard, settles briefly after a tap / open, types, reads the field
  back (zero-width characters and a field's formatting ignored) and, when characters were lost, selects all and types
  it again (≤ 2×; still missing: `type_mismatch`, the batch stops). A field that shows no text is not retyped. The
  result says "the field lost characters: typed again".
- The open step (device_open, `{open}`) returns when the app's window is drawn (≤ 5 s), not after a fixed 700 ms; the
  old app still in front after that is `not_in_front` and the batch stops there.
- A tap by text (device_tap text, `{tap: "Visitors"}`) goes to a bridge with the `tap_text` cap as text: found on the
  screen as it is when the step runs (waiting ≤ 3 s for it), never at an older read's coordinates.
- The macro post-send check accepts the emptied message field showing its placeholder ("Message", no hint).
- Choosing a payment METHOD (Blinkit "PAY USING", "Google Pay UPI", "Add new UPI ID") is navigation; the final pay
  button ("Pay ₹245", "Pay now", "UPI Pay") stays gated.
- Tests: host `go test -run 'TestType|TestOpen|TestTapByText|TestLoose|TestPaymentMethod'` (pb_ready_test.go: a fake
  screen that loses letters typed before the keyboard is up, moves the focus late, draws an opened app late), and
  `fast-test`, `macros-test`, `ui-test`.

## Phone macros (b20, item 84)

Fixed per-app scripts run on the user's phone through the phone bridge in one call, no model in the loop
([docs/PHONE-MACROS.md](../../docs/PHONE-MACROS.md)): `device_macro_run({macro, params, device, approval_id?})`,
`device_macro_list`, `device_macro_show`, `device_macro_save`. Built-ins in `macros/<app>.json`
(`whatsapp.open_chat`, `whatsapp.send_message` (gated), `messages.latest_otp`, `otp_relay`); the agent's own in
`state/macros/`. Each step waits for its expected screen; the first failed expectation stops the run with the step, a
screenshot and the screen, and is logged (`state/macros/failures.jsonl`). Send steps stop with "ready to send" unless
`approval_id` is APPROVED (android-device.send, target the app's package). Code: `lib/macros.mjs`,
`lib/macrostore.mjs`, `lib/macroverbs.mjs`.

**The real Pixel's feedback (b20, item 86; docs/PHONE-LINK.md §9.4).**
- A view without a picture after 3 s gets screenshots (video-wire IMAGE) until the video's first key frame, and the
  bridge asks the phone's encoder for key frames. The video is sized to the link: Tailscale 720 px at 1 Mbit/s.
- device_status / device_list name the real link: "phone bridge over USB / Wi-Fi (Wireless debugging) / Tailscale
  (…DERP…)". They also show the link order and the last steps with their parts and UI reads.
- `device_connect({via: "usb" | "wifi" | "tailscale"})` forces a link. `device_setting({key: "preferred_link", value:
  "auto|usb|wifi|tailscale"})` is the bridge's preferred link.
- On a bridge, steps no longer dump the UI first (the bridge guards each step).
- Tests: `test/link-test.mjs`, `test/snap.browser.mjs`, plus checks in `test/fast-test.mjs`.

Tests (`node test/<file>`): `adb-test`, `scrcpy-test`, `ui-test`, `observe-test`, `helper-test`, `state-test`, `mcp-test` (fakes only, no device),
and `app.browser.mjs` (Chromium, the canvas origin's sandbox, a recorded H.264 stream). The phone link: `phone-test`
(the verbs through the real launchpad relay to `fake-phone.mjs`), `fast-test` (the b15 verbs against a fake phone bridge
with the drive session: [n], batches, approvals, scroll_to, routes, status, and the b16 keyboard / send-guard cases), `awake-test` (device_awake, the status line,
awake_dim_after_min, an older bridge), `macros-test` (the macro runner and every built-in macro against recorded WhatsApp / Messages screens: the shifting list, the lost characters, the send gate), `macro-verbs-test` (the device_macro_* verbs through the relay), `scrollto-vision-test` (scroll_to with a fake vision service: found on a screenshot, never tapped) and `phone.browser.mjs` (its live view). The phone bridge:
`bridge.browser.mjs` (the pairing form and buttons) and `bridge-e2e.mjs` (Cuttlefish as the phone on the Wi-Fi:
`KRIYA_HOST_BIN=<kriya-host> BRIDGE_ADB=<adb> node test/bridge-e2e.mjs`; skipped without them).

`vendor/scrcpy-server-v5.0.1` is the server of [scrcpy](https://github.com/Genymobile/scrcpy) v5.0.1 (Apache License
2.0, © Genymobile and Romain Vimont), unmodified (sha256
764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536).
