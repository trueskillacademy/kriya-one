# The clicker (presenter) with Kriya One

A wireless presenter is how you drive Kriya One hands-free. A Norwii N9S, for example, is a USB dongle that shows up as
three input devices: a keyboard (PageUp / PageDown / B / . / F5 / Esc / Tab / Enter), a consumer control (the volume
keys) and an air mouse (pointer movement plus a left click). What each button does is the clicker mapping
(`web/clicker-map.js`, learned in Settings → Clicker): ▲ / ▼ switch canvas tabs, the presentation button talks (one
press) or answers the item on screen (a double press), holding ▼ cancels, and so on.

In a browser, a key only reaches Kriya while its page has the focus. When the focus is inside a canvas page (a
cross-origin iframe), the panel gets nothing. **Kriya Host fixes that.** It reads the presenter straight from the
device, holds it exclusively where the OS allows it, and sends each button to Kriya One over the machine's existing
authenticated connection. Kriya One then runs the same actions as before, whatever has the focus.

## Kriya Host with the clicker

On a machine that already runs Kriya Host for jobs:

```sh
kriya-host join https://kriya.example XXXX-XXXX-XXXX --clicker   # or: kriya-host clicker on
kriya-host clicker learn                                          # press any button on the presenter
```

On a machine that only does the clicker (a meeting-room PC, the laptop at the TV), the install command from Kriya One
(Settings → Machines → Add machine) with `--clicker-only` added. It needs no Node.js: it downloads the kriya-host binary
from your Kriya One.

```sh
curl -fsSL https://kriya.example/host/install.sh | sh -s -- --join XXXX-XXXX-XXXX --clicker-only     # Linux, macOS
~/.kriya-host/bin/kriya-host clicker learn
```

```powershell
& ([scriptblock]::Create((irm https://kriya.example/host/install.ps1))) -Join XXXX-XXXX-XXXX -ClickerOnly   # Windows
& "$env:USERPROFILE\.kriya-host\bin\kriya-host.exe" clicker learn
```

With Node.js on the machine, the launcher from the Kriya portal does the same (it downloads the same checked binary
from the portal instead): `npx -y https://getkriya.in/kriya-clicker.tgz join https://kriya.example XXXX-XXXX-XXXX`.
(`npx kriya-clicker …` without the URL doesn't work: the package is not on the npm registry, docs/KRIYA-HOST-NPX.md.)
Either way the service that stays running is the kriya-host binary alone; Node.js is only the launcher's.

The install script's `--clicker-only` and the `kriya-clicker` launcher both run `kriya-host join [URL] CODE --clicker-only`. A clicker-only machine runs no jobs, no
desktop control and no phone bridge. Its caps report `jobs: []` and `clicker.only: true`, and the machine refuses every
call except `health`, `clicker` and `ping`.

Commands:

| command | what it does |
| --- | --- |
| `kriya-host clicker learn` | "Press any button on your clicker": watches every input device (none of them grabbed), takes the first key or button press (the mouse's left button and modifier keys are ignored, and so is anything in the first 0.6 s, such as the Enter that started the command), and saves that device's USB vendor and product id (and its name) in `~/.kriya-host/config.json` under `clicker.devices`. It also turns the clicker on. `--vid 0x3243 --pid 0x0122 [--name …]` saves an id without pressing anything. |
| `kriya-host clicker list` | Every input device: VID:PID, name, kind (`keys`, `pointer`, `pointer+keys`, `buttons`), whether this user can read it, and what Kriya Host would do with it (grab, read without a grab, or leave it to the OS). |
| `kriya-host clicker status` | The clicker settings, the learned presenter, and its nodes that are plugged in now. |
| `kriya-host clicker test [--all]` | Prints the events exactly as Kriya would get them, from the learned presenter, grabbed. `--all` shows every device, none of them grabbed. While the service holds the presenter, `test` gets "busy". |
| `kriya-host clicker on` / `off` | Turns the bridge on or off; a running Kriya Host picks it up at its next scan (within 3 s), with no restart. A clicker-only machine can't be turned off: `kriya-host uninstall` removes it instead. |
| `kriya-host clicker air-click talk` / `mouse` | What the air mouse's click does: Talk (the default) or an ordinary mouse click. Kriya One's Settings → Clicker sets the same (`airClick` in `config.json`). |

While `kriya-host run` is connected, it rescans every 3 s. That covers hotplug: a dongle that is plugged in, unplugged
and plugged in again is picked up again. So is a change to the config, which means `clicker learn` beside the running
service takes effect without a restart. When the connection drops, the devices are released, so the presenter goes
back to being a plain keyboard until Kriya Host reconnects.

### What is grabbed: the air mouse's movement stays with the OS, its click is Talk

A device is matched by VID and PID, which covers all of its input nodes. A node with no ids is matched by name. Each
matching node is then handled by what it does:

- **A keyboard or consumer node** (keys, volume): grabbed exclusively. Its keys reach no other program, including the
  desktop, the browser and a canvas page.
- **A pointer node** (the air mouse), with "Air-mouse click = Talk" on (the default for a learned presenter, 0.4.5):
  grabbed too, and every event of it except the left button (BTN_LEFT: the presenter's centre / left button) goes
  straight back to the desktop through Kriya Host's own virtual mouse ("Kriya Host clicker pointer", made with
  `/dev/uinput`), so moving it still moves the cursor and its other buttons still click. The left button becomes
  Talk: `{"type":"action","action":"talk","phase":"down"}` on press and `{"type":"action-up"}` on release, so a press
  starts talking (press again to send) and a long hold is push to talk, as the old desk bridge did. One press is
  exactly one Talk: the same press reported by another node of the presenter (some report BTN_LEFT on the keyboard
  node too) is dropped, and a held click whose node is unplugged is let go. Without write access to `/dev/uinput` the
  node stays the OS's (an ordinary click) and the hello says why (`airClick:"mouse"`, `airClickWhy`); the desk's setup
  gives the user that access (docs/DESKTOP-CONTROL.md). That is Linux; macOS and Windows do the same their own way
  (below, under Per OS).
- **A pointer node with the setting off** (`kriya-host clicker air-click mouse`, or Settings → Clicker): not opened at
  all. Moving it still moves the OS cursor, and its left click works natively in the browser, so you can click
  Kriya's main controls with it.
- **A node with both pointer movement and keys:** read without a grab, because the pointer must keep moving the
  cursor. Its key events carry `seize:false` and Kriya One de-duplicates them (see the Windows section). Its mouse
  buttons are never forwarded, since the OS already acts on them.

## Per OS

### Linux

Kriya Host reads `/dev/input/event*` through evdev: `EVIOCGRAB` to hold a device, and `/sys/class/input/eventN/device`
for the name, ids and capabilities. It doesn't need cgo. The device nodes are `root:input 0660`, so the user who runs
Kriya Host needs access once. Kriya Host prints the exact commands when it gets `EACCES`:

```sh
sudo tee /etc/udev/rules.d/70-kriya-clicker.rules >/dev/null <<'EOF'
SUBSYSTEM=="input", ATTRS{idVendor}=="3243", ATTRS{idProduct}=="0122", MODE="0660", GROUP="input", TAG+="uaccess"
EOF
sudo udevadm control --reload && sudo udevadm trigger      # then unplug and replug the dongle
```

`TAG+="uaccess"` gives the device to whoever is logged in at the seat (a `systemd --user` service of that user
included). The alternative is `sudo usermod -aG input $USER` and logging in again, but that gives access to every
keyboard.

### macOS

Kriya Host uses IOKit HID through `github.com/ebitengine/purego`, so there's no cgo and the binary still
cross-compiles. Each HID interface is its own device. The keyboard and consumer interfaces are opened with
`kIOHIDOptionsTypeSeizeDevice` (exclusive); the air-mouse interface is left alone. Reading a keyboard needs the
**Input Monitoring** permission: System Settings → Privacy & Security → Input Monitoring → kriya-host.
`kriya-host clicker learn` asks for it (`IOHIDRequestAccess`). After you grant it, restart the service with
`kriya-host start`. Without the permission, opening the device fails and the log says so.

This code path is compile-checked only so far. See `MAC-WIN-TEST.md`.

**The air mouse's click = Talk on macOS (0.4.7):** with the setting on, the air-mouse interface is seized as well
(`kIOHIDOptionsTypeSeizeDevice`). Its left button (usage 1 on the Button page) becomes Talk; its movement, wheel and
other buttons are posted back to macOS with `CGEventPost` at the HID level, so the cursor still moves (stopping at the
screen edges) and right / middle clicks and drags still work. Posting needs the **Accessibility** permission and
seizing needs **Input Monitoring**. Kriya Host checks both before it takes the air mouse: when one is missing, it asks
macOS once (the system prompt), leaves the air mouse alone (an ordinary click, so the cursor never freezes) and the
hello says which permission to give, in words that Settings → Clicker shows ("macOS hasn't given kriya-host
Accessibility yet … System Settings → Privacy & Security → Accessibility, turn kriya-host on there … then run
`kriya-host start`"). If Accessibility is taken away while the air mouse is held, Kriya Host lets it go within two
seconds. The posted movement is the presenter's own delta, without macOS's pointer acceleration (an air mouse already
scales its movement; check the feel on a real Mac: MAC-WIN-TEST.md).

**The air mouse's click = Talk on Windows (0.4.7):** Windows can't give a mouse to one program, so Kriya Host doesn't
take it: while the presenter's pointer is passed through, a low-level mouse hook (`SetWindowsHookEx(WH_MOUSE_LL)`)
sees every left button event and Raw Input for mice (`RIDEV_INPUTSINK`) says which device each came from. The two are
paired in order (`host/clicker_pass.go` llGate): the presenter's left button is swallowed and becomes Talk; every
other mouse's click goes through untouched. When Windows runs the hook before Raw Input has said whose click it was,
the click is held for a moment and given back with `SendInput` once it is known to be another mouse's (or after
200 ms, for clicks Raw Input never reports, such as touch). Injected input (`SendInput`, the desk's remote control) is
never touched. The presenter's movement, wheel and other buttons are never taken from Windows. No permission is
needed. The hook is removed when no presenter pointer is open. `KRIYA_HOST_CLICKER_HOOK=nodefer` (in the service's
environment) never holds a click: one whose Raw Input comes late goes through at once (a click given back with
`SendInput` can't reach an elevated window), and a presenter press reported that late is then an ordinary click.

Both are compile-checked and unit-tested with fakes only so far: see `MAC-WIN-TEST.md`.

### Windows: no seize, and how a press still counts once

Kriya Host uses Raw Input (`RegisterRawInputDevices` with `RIDEV_INPUTSINK` on a hidden window, and
`GetRawInputDeviceInfo` for each device's path, which carries `VID_xxxx&PID_xxxx`). It doesn't need cgo. Windows has no
user-mode way to take a keyboard away from the system, so the presenter's keys **also reach the focused window**.
Every event says `seize:false`.

Kriya One makes sure one press is one action:

1. **The panel ignores the browser's own copy.** While a clicker that doesn't hold its device is connected, the panel
   page ignores its own keyboard events for the presenter's keys (`web/clicker.js` `localDup`). That covers the keys
   in `HOST_KEYS` (PageUp, PageDown, Tab, Enter, Escape, F5, b, ., volume) plus any other key that clicker has sent.
   Only the bridge's copy drives the action. There is no time window to tune, and the order doesn't matter: the
   browser's copy usually comes first and is simply not acted on. The browser keeps the key's native meaning (Tab still
   moves the focus, PageDown still scrolls a page). Only the clicker action is skipped. While such a clicker is
   connected, a keyboard used beside it doesn't trigger clicker actions for those keys. F8 and the other keys stay.
2. **Canvas pages stop handing keys over.** While a Kriya Host clicker is live (`hostClickerLive()`), canvas pages
   stop forwarding the presenter's keys (`web/canvaskeys.js` and `bridge.js`). The keyboard's global keys (F8: talk
   from anywhere) are still handed over, since no presenter sends them; a copy a non-seizing host clicker also sent
   is dropped as above.
3. **The server drops repeats.** Each event's id is `<boot>-<seq>`, increasing within one kriya-host run. The server
   (`launchpad/server/hostclicker.ts`) drops any id at or below the last one it saw from that machine for that boot,
   whether it's a resend or an out-of-order copy.
4. **One tab acts.** Each press goes to the tab the user is at (see "Several panels open" below).

**Not done: swallowing the keys at the OS level.** I looked at three options and none of them works without a driver:

- `RIDEV_NOLEGACY` only stops the legacy `WM_KEYDOWN` messages to the app that registers it. Other apps, including
  the browser, still get the key.
- A low-level hook (`WH_KEYBOARD_LL`) can swallow keys system-wide without a driver. It runs before raw input is
  delivered and doesn't say which device a key came from. Telling the presenter apart would mean holding every
  PageDown in the hook until the matching `WM_INPUT` arrives, and a key the hook swallows may never produce one. That
  is fragile, and I couldn't test it here.
- Interception (oblitum/Interception) can do it cleanly, but it needs a kernel driver.

So Windows relies on the de-duplication above. That works for the panel. A canvas page that has the focus does still
act on the key natively, for example PageDown scrolls it. The volume keys reach Kriya only if Windows reports them as
keyboard keys (`VK_VOLUME_*`). Windows always acts on them too.

This code path is compile-checked only so far. See `MAC-WIN-TEST.md`.

## Several panels open

Each event goes on the panels' event stream as `{type:'clicker', machine, label, ev, to, route}`. `to` is the panel
tab on **that same machine** (R20, 0.4.11: the desk's clicker drives the desk's Kriya One window, even when Kriya One
was used last on the phone or a laptop; `server/inbox.ts` `clickerRoute`):

- a tab whose browser chose that machine's clicker (Settings → Clicker → **Send <machine>'s clicker to this window**,
  kept in that browser as `upa.clicker.here` and sent with the tab's view state, `POST /api/panel/active`
  `clickers`), else
- a tab whose event stream comes from the address the machine's Kriya Host is connected from (behind Tailscale serve
  both carry the machine's tailnet address in `x-forwarded-for`);
- among those, the one in view, focused last; with none open, the tab the user is at: of the tabs whose stream is
  open, the most recently focused one that is in view (`foremostPanel`).

`route` (`{tab, why: 'pinned' | 'machine' | 'foremost'}`, also in `GET /api/one/clicker`) is what Settings → Clicker
shows: "desk clicker → this window (Kriya One on desk itself)". Only that tab acts, so a laptop and a phone with Kriya open don't both switch tabs, cancel or
approve on one press. Every tab still gets the hellos for Settings → Clicker. On top of that, a talk that a press
starts uses the press id as its take id (`server/takes.ts`), so even a second panel that acted anyway can't send the
same spoken message twice.

## The protocol

Machine to Kriya, on the authenticated `/host/connect` WebSocket:

```json
{"t":"clicker","ev":{"type":"hello","source":"host","enabled":true,"configured":true,"seize":true,"pointer":"os",
  "devices":[{"path":"/dev/input/event7","name":"Norwii N9S Keyboard","vid":"3243","pid":"0122","kind":"keys","grabbed":true}]}}
{"t":"clicker","ev":{"type":"key","key":"PageDown","code":"KEY_PAGEDOWN","down":true,"id":"htp9g3q-12","at":1795950278026,"seize":true}}
{"t":"clicker","ev":{"type":"button","button":2,"code":"BTN_RIGHT","down":true,"id":"htp9g3q-13","at":1795950278100,"seize":true}}
```

- A hello is sent on connect and whenever the set of held devices changes, for example on unplug.
- `key` is the browser's `KeyboardEvent.key`. `code` is the evdev name; macOS HID usages and Windows virtual keys are
  translated to the same names. `repeat` is set for key repeats, and `shift` / `ctrl` / `alt` / `meta` while held.
- `button` follows `MouseEvent.button` numbering.
- `action` / `action-up` with `action:"talk"` and `code:"BTN_LEFT"`: the air mouse's click (above). The launchpad's
  cleaner lets no other action through from a machine.
- The hello's `airClick` is `"talk"` or `"mouse"`; `airClickWhy` says why it is a mouse click although Talk is set.
  `pointer` is `"forward"` while a pointer node is passed through, else `"os"`.
- Kriya to machine: the `clicker` call with `{"airClick":"talk"|"mouse"}` sets it (`POST /api/one/clicker/air-click`
  from Settings → Clicker); the running bridge picks it up on its next scan.

This is the TV bridge's event shape (`deploy/tv-kiosk/clicker-bridge`), so the panel's `fromBridge` handles it
unchanged: the same mapping, the same learn screen, and the same action names (`next`, `prev`, `talk`, `answer`,
`cancel`, `repeat`, `approve`, …).

Kriya side:

- `launchpad/server/hostclicker.ts` keeps only the known fields, caps string lengths, allows at most 50 events a second
  per machine and drops repeated ids.
- `server/oneclicker.ts` puts the event on the panels' stream.
- `GET /api/one/clicker` returns each machine's clicker as last heard.
- caps also carry a `clicker` object: `{enabled, only, configured, seize, devices}`.

## Testing

- Go: `host/clicker_test.go` and `clicker_linux_test.go` cover the key table, HID usage mapping, VID/PID matching, what
  is grabbed, the event JSON, the streaming manager with a fake device source, learn, and clicker-only dispatch.
- Server: `test/oneclicker.test.ts`.
- End to end: `test/clicker-host-browser.test.ts`.
  - A Windows-like machine over the real WebSocket, with the bridge copy and the keyboard copy of each press, focus on
    the panel or in a canvas page: one action per press.
  - On Linux with Docker: a virtual uinput presenter (made-up id 3243:0122) held by the real kriya-host binary.
    PageDown, PageUp, Tab and Enter, with the focus in the cross-origin canvas page, run next, prev, talk and answer,
    each once. No key reaches the canvas page or any other reader of the device.

## Without Kriya Host: canvas pages forward keys

When you click into a canvas page (a design, a report, a tool app), that page has the keyboard focus. Canvas pages load from another origin (`server/canvasorigin.ts`, `web/canvasframe.js`), or from an opaque sandboxed origin as a fallback. So the presenter's keys used to reach the page and never the panel, and PageDown scrolled the page instead of switching tabs. Now the page's bridge (`web/bridge.js`, injected as `/_upa/bridge.js`) hands the panel's clicker keys over to the panel, and the panel runs them through the usual mapping (`web/clicker.js`, `web/canvaskeys.js`).

### What is forwarded

- **Only the keys the panel names.** The panel sends `{upa:'clicker-keys', keys}` to its canvas frames: in reply to the bridge's `{upa:'clicker-hello'}` when a page loads, and again whenever the map changes, the clicker is first seen, or a bridge comes or goes. Until a page hears this from the window it is shown in, it forwards nothing and prevents nothing. So a canvas page opened in its own tab, or framed by anything other than the panel, keeps every key.
- **The panel names a key only if it is bound to an allowed action** (see the allowlist below). A key you have learned for approve or for an automation is never handed over, so the page keeps it.
- **Tab, Enter, Esc and Space are named only after this browser has seen the clicker** (a ▲ ▼ press). This is the same rule the panel follows (`SHARED_KEYS`), so keyboard users keep these keys in the page.
- **The bridge only forwards real key presses:**
  - `isTrusted` keydown and keyup events, caught in the capture phase.
  - No Ctrl, Alt or Meta.
  - No auto-repeats: the press is still `preventDefault`ed, but no message goes out.
  - A release is forwarded only if its press was.
- **In a text box** (input, textarea, select, contenteditable, including inside shadow DOM), only non-text keys are forwarded: PageUp, PageDown, F5, F8, the volume keys. Letters, `.`, Tab, Enter, Esc and Space keep typing and moving the focus in the page.
- **Enter on a focused button, link, summary, input control or ARIA widget** (role button, link, tab, …) keeps its meaning and activates the control. The exception is an Enter that comes within 450 ms of a forwarded Tab: the USB clicker's double press sends Tab then Enter.
- **A forwarded key has its default prevented,** so PageDown doesn't also scroll the page and F5 doesn't reload it. The page's own listeners still see the event; we deliberately don't call `stopPropagation`.

### What the panel accepts

The panel accepts a `{upa:'clicker-key'}` message only when all of these hold:

1. `e.source` is the `contentWindow` of one of the panel's own sandboxed canvas iframes. Its `src` must be a canvas path: `/_c/<token>/canvas/…`, `/tools/<slug>/app…`, `/files`, or `/public/`.
2. `e.origin` is the origin that frame was loaded from, or `"null"` for the opaque fallback. A frame that navigated somewhere else is refused.
3. That iframe is `document.activeElement` (the focus really is inside it) and `document.hasFocus()` is true.
4. No TV clicker bridge is connected and no Kriya Host clicker is live (`hostClickerLive()`); see below.
5. The rate is at most 10 presses a second.

Messages from a nested frame inside the canvas page, a popup, or an iframe from another origin are all ignored. The browser test checks the nested-frame and other-origin cases.

### The allowlist, and why

The canvas is untrusted content (docs/PROMPT-INJECTION.md). Its own script can post exactly the message the bridge posts. So a key from a canvas page may run only actions that a forged press can't use to decide or send anything without the user:

| Allowed | Refused |
|---|---|
| talk, answer, cancel, repeat, prev, next, page-up/down, scroll-up/down, volume-up/down, point, pin, undo, reviewmode, chat-fullscreen, canvas-fullscreen | approve, changes, review (send the review), automation-a/b/c, play-updates, dictate-secret |

- **Talk and answer** only start listening: nothing goes out until you speak. A press during a take sends what you said, which is how the clicker always sends.
- **Answer while point mode has pins** would send the review, so it is refused from a canvas page.
- **While secure dictation is open,** nothing from a canvas page runs at all.
- **The refusal covers the whole gesture.** A double press or long press that includes a forwarded press runs under the same allowlist, for 1.2 s after it.
- **A refused action shows a toast:** "That clicker button works only with the focus on the panel: click outside the canvas page first".

### Kriya Host or a TV bridge has the presenter: no forwarding

A press must never count twice. While the TV clicker bridge is connected, or a Kriya Host clicker is live, the panel takes no canvas keys: `hostClickerLive()` is true from Kriya Host's hello with a working device until it goes offline. Those helpers deliver the presenter's presses whatever has the focus. The panel also announces an empty key list to its canvas frames, so pages stop forwarding and stop preventing defaults, and behave normally. When the bridge or host goes away, the keys are announced again.

### Limits

- **It works only while the Kriya One (PWA) window has the OS focus and the canvas page has the keyboard focus.** Nothing is grabbed, so the OS and other apps still see the keys. A background tab or a minimized window gets nothing. That is what Kriya Host `--clicker` is for: it reads the presenter itself and works regardless of focus.
- **Focus inside a frame nested in the canvas page** (an embed within the page) is out of reach: that frame has no bridge talking to the panel.
- **Keys you have learned for approve, request changes, sending a review, automations, playing updates or secure dictation** work only with the focus on the panel. One click outside the canvas page is enough, or wait for the panel to take the focus back after two minutes idle.

### Air mouse left click

A real left click on the panel's main controls works straight after the focus was inside a canvas page: the Talk button, the canvas tabs, and Approve on the approval bar. `clicker.js` ignores the left button (`onMouse` returns for button 0), and the Approve button's `trusted(e)` check accepts a real click. `test/canvaskeys-browser.test.ts` covers this.
