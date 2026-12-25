# Desktop control: the agent drives the user's own Linux PC (item 79)

The user (hands-free: voice and a Norwii clicker) tucks Kriya Desktop away as a small dot (kriya-desktop
`docs/DOT.md`), so the screen is free for other apps, and asks the assistant to do things on the PC itself: open
Files, click through a dialog, type a note, switch windows. The built-in **desktop** tool (`tools/desktop`) does it
through the machine's **Kriya Host**.

```
 agent ── desktop tool (tools/desktop) ── upa verb desktop_link ── launchpad /agent-api/desktops
                                                                    (launchpad/server/desktoplink.ts)
                                                                        │ the machine's link (hostlink.ts), call "desktop"
 desk PC (GNOME 50, Wayland) ◄────── Kriya Host: host/desk.go ◄──────────┘
   AT-SPI (the accessibility bus)  ◄── host/assets/desk_helper.py (one long-lived process, JSON lines)
   xdg-desktop-portal RemoteDesktop + ScreenCast (input, a one-time grant kept by a restore token), Screenshot
   or ydotool (uinput) as the input fallback
   $XDG_RUNTIME_DIR/kriya-desktop-drive/{state,stop}.json ◄──► Kriya Desktop's dot (the ring, the hand-back)
```

## Kriya One (no launchpad)

In `KRIYA_MODE=one`, `desktop_link` does not go through the launchpad. It uses the machines joined to Kriya One itself
(Kriya One settings → Machines; `server/onehostlink.ts`, registered by `server/onehosts.ts`), and the launchpad's rules
(`desktoplink.ts`: the ops, the time limits, 240 steps a minute). Every joined machine belongs to the one owner.
Kriya Desktop pairs with Kriya One through Kriya One settings → Kriya Desktop: a one-time code, `server/onedesktop.ts`
(kriya-desktop `docs/PAIRING.md`). Its health goes to Kriya One's `POST /api/desk-health` and shows in desktop_status.

### Working in the user's apps: a part of Companion (Beta) in 0.5.9 (NAT-DESKCTL1)

It has no switch of its own. It is set up in Companion's window (`web/companion/setup.js`) or on Companion's card in
Settings → Devices → Machines (`web/one/cards/companionbeta.js`); behind both are `server/agentdesktop.ts` and
`tools/desktop/lib/agent-desktop-bin.mjs`. Companion itself is on unless the user switched it off (`server/companion.ts`).

- **States** (`desktopSetup()`): new, off (the user said no: Companion asks first, never by itself), downloading, failed,
  missing, permission, ready, unsupported.
- **Companion off** also ends a running step and switches this off (`withCompanion` in the record); on again brings back
  only that. An upgrade with this on and Companion off keeps it working in the chat.

- **Flag:** per-machine `"desktop.beta"` in `$UPA_HOME/.one/hosts/desktop-beta.json` (`0600`), **OFF** by default.
  Only `local` can be turned on; a switch-off during the download wins.
  Only the signed-in user in Settings or Companion's window (panel cookie + `x-upa-panel` token, no Bearer token) may change it; assistants
  and workers are refused with HTTP `403`.
- **Binary:** pinned `agent-desktop` 1.4.1 (Apache-2.0, `github.com/vercel-labs/agent-desktop`) downloaded from its
  official GitHub release archive only when turned on, SHA-256 verified before unpacking, stored in
  `~/Kriya/tools/agent-desktop/1.4.1`.
- **Interface for `tools/desktop`:** `tools/desktop/lib/agent-desktop-bin.mjs` exports
  `resolveAgentDesktop() → { path, version, ok, why }` and `isDesktopBetaOn(machineId)`.
- **Check again:** runs `agent-desktop --version` and `agent-desktop permissions` and always displays a visible result.

**The driver.** The same `desktop_*` verbs, machine id `local`:

```
desktop tool (lib/beta.mjs: words only) ── desktop_link ── server/desktopdriver.ts ── tools/desktop/lib/ad-driver.mjs
   flag, approvals, untrusted workers, lock screen, Stop, child process ──┘              rules: lib/ad-guard.mjs
```

- **Observe:** the first `desktop_read` gives the whole window; each later answer only what changed. A number is never
  given to a second element. The release has no `snapshot --since`: the driver compares snapshots itself.
- **Act:** by number (or a name that fits exactly one element), in the background where the app allows it; typing
  brings the window to the front when it must. The element's name is read again just before. After each step the window
  is read and the answer says what changed, "no effect was seen" or "not certain". Nothing is repeated by itself. A
  stale element is not used: the window is read again and shown.
- **File first** (`lib/ad-files.mjs`): what lives in a file is made as a file and shown with `desktop_open({file})`. It
  answers when a window with that name is there, or says what came up instead. Only documents, only from the assistant's
  own folders (the real path counts, so a link out of them is refused); no programs, scripts or pages, nothing that holds
  macros, and nothing whose content is not what its name says. A
  changed one is given as `new_version`: it takes the file's place only when nobody changed it since and no app has it
  open; else it is kept beside it (`squares-2.xlsx`) or refused with `changed`. No window is closed.
- **Several steps in one call** (`desktop_steps`, up to 50): each step runs through the same checks as alone, with one
  approval id for all (it covers the same kind of step in the same app; throwing away unsaved work needs one that names
  that button). It ends at the first step that fails, has no visible effect or needs an approval, or when a dialog
  or another window comes up, and says which were done. Inside one call the lock screen's answer is used for at most one
  second. Each step counts for the limit per minute.
- **Tables as keys** (`desktop_type({table})`): only while the focus is seen in the sheet of a known spreadsheet app; at most 500
  keys, and a look before every cell, space and Enter. It ends when the sheet is no longer in front, a dialog or menu is
  open, or something else has the focus. The keys name the window, and on X11 the program refuses them while a dialog has
  the focus. What remains: a dialog that comes up within one word may get the rest of that word's letters. The keys go to the program's `mcp` mode on stdin, never on its command line.
- **Speed:** the window's parts are read at the same time, and the look after a step starts while the program that acts is
  still ending.
- **Checked on the server, for every program call:** the flag, Stop, the lock screen (not known counts as locked).
  Then: an approval of the matching kind and app for send, pay, delete and install (it must have been asked for with
  that action and target); an approval naming the button (`desktop.unknown`, "Senden in Mail") when its words are not
  English ones the driver knows (`lib/ui-words.mjs`), also for a plain OK, Enter or Delete in such a window; no password, card or PIN field; no
  system permission question; not Kriya's own window; no web page (that is the web-browser tool's); no chord that
  locks, logs out or opens the system's controls. An untrusted worker may only look.
- **Stop:** the bar in the panel (`web/desktopstop.js`, `POST /api/one/machines/local/computer-stop`) kills the running
  program. Steps are refused until a user message newer than the Stop; what a canvas page posts in the user's name does
  not count.
- **Privacy:** typed text goes through stdin; logs have the step and its outcome only. The program's saved windows
  (names, no values) are in `$UPA_HOME/.one/desktop-control` (`0700`), removed on Stop and after 10 idle minutes.
- **Not in the Beta:** screenshots, x / y, right or double clicks, clicks that need the real mouse, and joined Mac and
  Windows computers: the program is neither installed nor checked there, so a flag for such a machine opens nothing.
  A key or mouse move by the user does not stop it: only Stop does.
- **Tests:** `tools/desktop/test/beta-test.mjs`, `test/desktopdriver.test.ts`, `test/desktopstop-browser.test.ts`, with
  `tools/desktop/test/fake-agent-desktop.mjs` answering in the released program's shapes.

### Computer control per machine (0.4.7, item B4): no terminal, no Kriya Desktop

Settings → Devices → Machines shows **Computer control: on/off** on each joined machine (`web/one/cards/machines.js`,
`server/onecomputer.ts`), off by default:

- **On** (the user ticks it): Kriya One asks the machine's Kriya Host to turn its own desktop control on
  (`desktop_setup {enabled: true}`, `host/desk_remote.go`; GNOME accessibility on too) and keeps the switch in
  `$UPA_HOME/.one/hosts/computer-control.json`. The machine refuses when its user ran `kriya-host desktop disable`
  there (a local "off" wins until `kriya-host desktop enable`), on macOS / Windows (not yet), or when it is an older
  Kriya Host. The caps go out at once, so the tool sees it straight away.
- **Off**: `desktop_link` refuses every step (status too) before the machine is asked, whatever the machine says, and
  the machine is told to turn its desktop control off.
- **Stop now**: the machine hands control back to the user at once (`desktop` op `stop`): the same hold as a key
  press or a tap on Kriya Desktop's dot, so the next steps are refused until the user says to carry on. A key press or
  mouse move at the machine does the same without Kriya Desktop (Mutter's idle time).
- The note per OS: GNOME asks once at the machine to allow remote control (the RemoteDesktop portal; choose Allow and
  Remember) unless ydotool is set up there; python3-gi is needed. macOS and Windows: **Linux only for now**; the caps
  say `supported: false` and the tool answers `unsupported`. The plan: the same helper protocol on the Accessibility
  API + CGEvent (purego, as `host/clicker_darwin.go`) and on UI Automation + SendInput.

The approvals (send / pay / delete / install), the lock screen, password fields and the hand-back are the same as
with the launchpad: they live in the tool and in Kriya Host.

## Verbs

| verb | what |
|---|---|
| `desktop_status` | the PCs the agent may drive: online, on/off, input (portal granted? ydotool), driving, the user took over, locked |
| `desktop_read` | the window in front as numbered elements: `[3] button "Save"`, fields with their value, states; plain text unnumbered. Untrusted data |
| `desktop_click` | `"[3]"` or an element's text (AT-SPI: its own press / click / activate action, no pointer needed), else the vision service on a screenshot, or `x, y` + `what` (screen pixels) |
| `desktop_type` | into `"[3]"` or the focused field; `enter`. A single-line field's text is replaced (AT-SPI editable text); a multi-line text area, a document or a terminal is never replaced by default: the text is typed at its caret (in a page of Kriya's Chrome: at the end when it wasn't focused). `replace: true` / `false` overrides (0.4.7) |
| `desktop_key` | `"Enter"`, `"ctrl+s"`, `"alt+Tab"`, `"super"`… |
| `desktop_scroll` | `dy` / `dx` steps, at `x, y` |
| `desktop_open` | an app by name or desktop id (its .desktop file), in the user's session; waits for its window; never twice; `url`; Chrome opens as Kriya's own Chrome |
| `desktop_web_goto` | Kriya's Chrome: a url in the current tab or a new one |
| `desktop_windows` / `desktop_focus` | the open windows (AT-SPI frames) / bring one to the front (the overview's search: Super, name, Enter; Wayland lets no app raise another's window) |
| `desktop_screenshot` | the Screenshot portal: a half-size JPEG file (or `full`) |
| `desktop_window` (a verb of the agent, not the tool) | Kriya Desktop itself: `dot`, `restore`, `game` (`desk.dot` on the desk panel); `gamepad: off \| on`, the panel's Gamepad control (item 99; applied by the desk panel, web/desk.js; item 101: it also turns Kriya Desktop's PS-button wake on / off, through `UPADesk.gamepad`) |

## Reading: the accessibility tree first, the screenshot second

- AT-SPI gives the active window's elements, their names, states and actions; GTK, Qt, Firefox, Chromium/Electron apps
  with accessibility on, LibreOffice. Password fields never carry text.
- **On Wayland an app knows only its own window**: AT-SPI's "screen" coordinates are window-relative. So clicks on
  tree elements use the element's own action (no coordinates needed), and `desktop_read` shows no `@x,y` there (on an
  X11 session it does).
- What the tree lacks (games such as Minecraft, canvases, apps without accessibility): `desktop_click({target:
  "Singleplayer"})` takes a half-size screenshot, asks the **vision** service (LocateAnything, `/v1/locate`, the
  same as the phone and browser tools) and clicks there in screen pixels.

## Fast and reliable (item 87)

What the real desk showed (11 Nov) and what changed:

- **Chrome had no accessibility tree** (one "frame"), so every step went screenshot → vision → coordinates.
  `kriya-host desktop enable` now also turns on GNOME's `toolkit-accessibility` (`kriya-host desktop a11y on|off|status`;
  `--no-a11y` skips it): GTK apps and Chrome started after it build their tree. Apps Kriya starts get
  `ACCESSIBILITY_ENABLED=1`, and Chromium / Electron apps `--force-renderer-accessibility`. An element without an
  AT-SPI action is clicked through its parent's action (a link's text) or focused and pressed (Enter / space): no
  coordinates. A coordinate click whose `what` names exactly one element of the last read uses that element instead.
  `desktop_read` on a Chrome that still has no tree says so and points to Kriya's Chrome.
- **Coordinate clicks landed off target** (ydotool's `--absolute` is a relative move from the corner, scaled by the
  pointer acceleration). Without the portal, Kriya Host now makes its own **absolute pointer**: a uinput device like a
  VM's tablet (`host/desk_uinput_linux.go`, ABS_X/ABS_Y over the whole screen, no acceleration); ydotool stays for
  keys and text. The screen's size (screenshot pixels) is kept in `~/.kriya-host/desktop/screen.json`, so a restart
  does not map clicks at the wrong scale (the portal path too). On an X11 session the pointer is read back after a
  move: a miss is moved again once, then refused (`pointer_miss`, nothing clicked). On Wayland no client can read it:
  the result says `pointer: absolute` (portal, uinput) or `unverified` (plain ydotool, and the tool says so).
- **`desktop_open` said "opened" when nothing started** (Kriya Host's service had no WAYLAND_DISPLAY / DISPLAY), and
  later three Chrome windows appeared. Apps now start in the user's graphical session: its variables from
  `systemctl --user show-environment` (GNOME puts them there), what is missing found in `$XDG_RUNTIME_DIR` (bus,
  `wayland-N`, Xwayland's authority) and `/tmp/.X11-unix`, started with `systemd-run --user` as their own
  `app-kriya-<id>-<ms>` unit (else a detached process). Then Kriya Host waits (20 s) for a **new window** of that app
  in AT-SPI's window list: only then "opened". A failed unit says its exit status (`not_started`); running without a
  window says so (`no_window`, "don't open it again"); asked again meanwhile, it waits for that launch instead of a
  second one. An app that already has a window is not started again (`new: true` for another). No graphical session:
  `no_session`. The desktop helper itself also starts with the session's environment.
- **Web pages: CDP.** `desktop_open({app: "Chrome"})` (or Chromium, Edge, Brave) starts **Kriya's own Chrome**: its own
  profile (`~/.kriya-host/desktop/chrome-profile`, 0700; a snap browser's `~/snap/<name>/common/kriya-profile`),
  accessibility on, remote debugging on **127.0.0.1 only** (`--remote-debugging-port=0`, the port from
  `DevToolsActivePort`; a port that answers on any other address of the machine is refused, `cdp_exposed`). Its state:
  `~/.kriya-host/desktop/chrome.json`. When it is the window in front (its AT-SPI pid's command line names that
  profile), `desktop_read` adds its page as `[w1]`, `[w2]`… (the web-browser tool's element list, run from the fixed
  scripts in `host/assets/desk_web.json`: Kriya Host never runs code the agent sends); `desktop_click("[w2]")` is a CDP
  click at that element's own point, `desktop_type` types through CDP (`Input.insertText`), `desktop_web_goto` navigates.
  The user's own Chrome (their profile) is never debugged; `"userChrome": true` in the desktop config makes
  `desktop_open` start the user's Chrome instead (no CDP). Same guard: lock screen, hand-back, approvals for
  send / pay / delete / install (by the element's name; Enter on a mail / chat page), never a password, card or
  one-time-code field.
- **Timing.** Every step's result carries `ms` and `timing` (each helper call, the launch, the CDP calls, in ms); one
  JSON line per step in `~/.kriya-host/desktop/steps.log` (op, ok, code, via, pointer, ms, phases; rotated at 1 MB) and
  the tool's `steps.log` in its state folder (the round trip and Kriya Host's own time). Never the text typed or read.

## Input: the RemoteDesktop portal, ydotool as the fallback

- **Portal** (default, `input: auto`): a RemoteDesktop session with keyboard + pointer and a ScreenCast monitor
  stream (absolute pointer moves need a stream). The **first** input step makes GNOME ask the user once ("Allow
  remote interaction"); `persist_mode=2` gives a restore token, saved (0600) in `~/.kriya-host/desktop/config.json`,
  and later sessions start silently. Kriya Host registers itself as `ai.kriya.KriyaHost`
  (`org.freedesktop.host.portal.Registry`, xdg-desktop-portal ≥ 1.19) so the grant is remembered for it. While the
  session is open GNOME shows its "being controlled / shared" indicator in the top bar; it closes 2 minutes after the
  last step. Text is typed as keysyms (Unicode too: ₹, é).
- **ydotool** (`input: ydotool`, or `auto` when the portal is missing): `key <code>:1 … :0`, `type --` for keys and
  text. It needs `ydotoold` running with access to `/dev/uinput` (root setup, see the desk steps). No grant dialog, no
  indicator. Pointer moves, clicks and the wheel go through Kriya Host's own absolute uinput device when the user can
  open `/dev/uinput` (`KRIYA_HOST_UINPUT` names another path); else `ydotool mousemove --absolute` (relative,
  unverified). The user's access (once, as root): a udev rule
  `KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"` in
  `/etc/udev/rules.d/60-kriya-uinput.rules`, the user in the `input` group, `udevadm control --reload && udevadm
  trigger`, log out and in.
- `kriya-host desktop enable [--input auto|portal|ydotool] [--ydotool PATH] | disable | status | grant` on the PC
  (its user only: Kriya can't turn it on). `grant` opens the portal session now, so the one-time dialog shows while
  someone is at the desk.

## Safety

- **Off** until the PC's user enables it. Only agents whose owner owns the machine or is listed on it (Settings →
  Machines) may drive it: not every admin. 240 steps a minute at most.
- **Never the lock screen** (org.gnome.ScreenSaver.GetActive: every step and the read refuse with `locked`), **never
  a password field** (AT-SPI role `password text`: typing into it, or while it has the focus, is refused; its text is
  never read). Lock / log-out / console chords (`super+l`, `ctrl+alt+Delete`, `ctrl+alt+F…`) are refused.
- **Send, pay, delete, install** need an APPROVED `request_approval({action: "desktop.send" | "desktop.pay" |
  "desktop.delete" | "desktop.install", target: <app>})`, checked by `outward_check` (tools/desktop/lib/guard.mjs)
  and again by Kriya Host (host/desk.go): clicks on Send / Post / Pay / Place order / Delete / Empty Trash / Install
  … , Enter (or Ctrl+Enter) in a chat or mail app, and install / delete commands typed into a terminal (`sudo`,
  `apt install`, `rm -rf`, `curl … | sh` …).
- **Hand-back**: while the agent drives (its steps, and 20 s after the last), Kriya Host watches Mutter's idle time
  (`org.gnome.Mutter.IdleMonitor.GetIdletime`, every 300 ms; it resets on any input, so a reset after the agent's own
  last input is the user's) and `stop.json` (Kriya Desktop writes it on a tap on the dot, any clicker press, or the
  user starting to talk). Either one hands control back at once: the dot's ring goes, `state.json` says why, and the
  agent's steps are refused (`user_control`, "ask the user whether to continue") for 15 s and until a new drive
  session; the tool forgets its numbered elements.
- Screen text is untrusted (`untrusted_wrap`); an untrusted worker's desktop is read only.

## Files

| where | what |
|---|---|
| `host/desk.go` | the `desktop` call: ops, the guard, the drive state and hand-back, the monitor, caps, `kriya-host desktop …` |
| `host/desk_input.go`, `host/desk_keys.go`, `host/desk_apps.go`, `host/desk_helper.go` | portal / ydotool input, key names, .desktop apps (Exec, accessibility flags), the helper process |
| `host/desk_session.go`, `host/desk_open.go` | the user's session environment, `systemd-run --user`, toolkit-accessibility; `open` (wait for the window, no duplicates) |
| `host/desk_pointer.go`, `host/desk_uinput_linux.go` | the absolute pointer (uinput), the screen size, the read-back |
| `host/desk_cdp.go`, `host/desk_web.go`, `host/assets/desk_web.json` (`gen_desk_web.mjs`) | Kriya's Chrome, CDP, the `web_*` ops |
| `host/desk_ext.go` | item 87's state, the `web_*` dispatch, the timing log |
| `host/assets/desk_helper.py` (+ `_test.py`) | AT-SPI tree / actions / editable text, lock, idle, the RemoteDesktop / ScreenCast / Screenshot portals |
| `launchpad/server/desktoplink.ts` | `/agent-api/desktops` (list, call), who may drive; `hostlink.ts` keeps `caps.desktop` |
| `server/desktoplink.ts` | the verbs `desktop_window` and `desktop_link` |
| `tools/desktop/` | the tool: `mcp.mjs`, `lib/desktop.mjs`, `lib/observe.mjs` (numbering), `lib/guard.mjs`, `lib/vision.mjs` |
| tests | `host/desk_test.go` (fake helper and ydotool; the pipe protocol), `host/desk_b21_test.go` (item 87: fake systemd-run / systemctl / gsettings by path, uinput events, a fake CDP server), `host/assets/desk_helper_test.py`, `launchpad/test/desktoplink.test.ts`, `test/desktoplink.test.ts`, `tools/desktop/test/desktop-test.mjs` |

## Limits

- Wayland: no window positions from AT-SPI; focusing another app's window goes through the overview's search; no
  client can read the pointer back (the uinput device is absolute, so it lands; plain ydotool is unverified).
- An app that never registers with AT-SPI is not seen as a window by `open`: it reports `no_window` (honestly) even
  if the app came up; `desktop_screenshot` shows it.
- Apps without an accessibility tree are reached by the vision service only (slower, about 1–3 s a step).
- Mutter's idle monitor is GNOME's: on other desktops only `stop.json` (the dot, the clicker, talking) hands back.
- The clicker bridge grabs the clicker exclusively: its presses do not reset the idle time, so the hand-back for
  them comes from Kriya Desktop (any clicker action writes `stop.json`).
