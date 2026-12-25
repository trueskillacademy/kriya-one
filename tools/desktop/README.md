# Desktop

The user's own Linux PC (the desk: GNOME on Wayland), driven by the agent through that machine's Kriya Host, so the
user (hands-free: voice and a clicker) can have anything done on it. The design, the setup on the PC (turn it on, the
one-time portal grant) and the safety rules are in [docs/DESKTOP-CONTROL.md](../../docs/DESKTOP-CONTROL.md).

```
tool (mcp.mjs, lib/desktop.mjs) → upa verb desktop_link → launchpad /agent-api/desktops → Kriya Host `desktop` call
  (host/desk.go) → its helper (host/assets/desk_helper.py: AT-SPI, the RemoteDesktop / Screenshot portals) or ydotool
```

- `desktop_read`: the window in front as numbered elements (lib/observe.mjs), from the accessibility tree (AT-SPI).
- `desktop_click` ("[n]", its text, or x, y + what), `desktop_type`, `desktop_key`, `desktop_scroll`,
  `desktop_open(app)`, `desktop_windows`, `desktop_focus(name)`, `desktop_screenshot`, `desktop_status`.
- Kriya's own Chrome (`desktop_open({app: "Chrome", url})`, item 87): its page joins `desktop_read` as `[w1]`, `[w2]`…
  (lib/web.mjs) and is clicked / typed into through CDP on the PC (exact, no screenshot); `desktop_web_goto(url)`.
- Beta computer: `desktop_open({file, new_version?})` shows a document, `desktop_steps` does up to 50 steps in one call,
  `desktop_type({table})` fills cells of a sheet. How to use them: [notes.md](notes.md).
- `desktop_open` waits for the app's window, says honestly when none came up, and never starts an app twice.
- Every step is timed: `steps.log` in the tool's state folder (and Kriya Host's own in `~/.kriya-host/desktop/`).
- Not in the tree (games, canvases): `desktop_click({target: "<text>"})` finds it on a half-size screenshot with the
  vision service (LocateAnything, lib/vision.mjs).
- Approvals (lib/guard.mjs, and Kriya Host checks again): send / pay / delete / install-like clicks, Enter in a chat or
  mail app, install / delete commands typed in a terminal → `request_approval({action: "desktop.<kind>", target})`.
- Never the lock screen, never a password field. The user takes over with any key or mouse move, a tap on Kriya's dot,
  the clicker or by starting to talk: the next steps are refused until the agent asks them.
- `DESKTOP_MACHINE` (manifest env): the machine to drive by default (else the one named like "desk").

Tests: `node --test tools/desktop/test/desktop-test.mjs` (a fake upa and Kriya Host with a fake AT-SPI tree; mcp.mjs
over stdio). Kriya Host's side: `host/desk_test.go`, `host/desk_b21_test.go`, `host/assets/desk_helper_test.py`.
