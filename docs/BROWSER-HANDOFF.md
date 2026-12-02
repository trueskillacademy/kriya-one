# Browser hand-offs

When the assistant's browser reaches something only the user can do (a CAPTCHA, a one-time code it can't fetch with
`browser_fill_otp`, an "is this you?" check, a login only they may make), it hands the browser to the user wherever
they are, and carries on when they hand it back.

```
agent:   browser_handoff({reason, session?})                       web-browser tool (tools/web-browser/lib/handoff.mjs)
           │ opens the session's live view on the canvas, then the browser_handoff verb (server/browserhandoff.ts)
           ├─▶ phone (Kriya app):  background update, kind "handoff", with handoff {id, session, reason, link, agent}
           ├─▶ the live view:      its canvas state {handoff} → THE banner: what to do, Take control, Dictate secret, Done
           ├─▶ every open panel:   `browser-handoff` event → a system notification only while out of sight
           ├─▶ launchpad (PWA):    POST /agent-api/browser-handoff → event → toast + notification (launchpad/web/browserhandoff.js)
           └─▶ chat:               ONE line, "The browser needs you: <reason>", changed in place to the end
user:    taps the notification → the link opens that session's live view on that device, in take-control mode
         does what is needed in the page (clicks and typing go to the agent's Chromium)
         "Done, hand back" (the live view's banner) → POST /api/browser-handoffs/<id>/done
agent:   inbox: [browser handoff done · <session> · hh:mm] The user handed the browser back after: <reason>. …
```

## The verb (web-browser tool)

`browser_handoff({reason, session?, remind_min?, timeout_min?, cancel?})`

- `reason`: what the user must do, in a few words ("solve the CAPTCHA on the login page").
- Reminds the user every `remind_min` minutes (default 5, `UPA_HANDOFF_REMIND_MIN`) and gives up after `timeout_min`
  (default 30, `UPA_HANDOFF_TIMEOUT_MIN`): the inbox then gets `[browser handoff timed out · <session>]`.
- One hand-off per browser session: asking again re-notifies the waiting one. `cancel: true` withdraws it (the agent got
  past another way); the notifications are cleared and no inbox item follows.
- The answer tells the agent to end its turn. The inbox item goes to the session that asked: the master's inbox, or a
  worker's own messages (the master's when the worker is gone). It says where the page is now (its host).

The agent server keeps the hand-offs in `state/browser-handoffs.json` (the last 50) and restores the timers after a
restart.

## Where the user is told

| Where | How | Opens |
|---|---|---|
| Phone, Kriya app | A background update (docs/voice-session.md) with `kind: "handoff"` and `handoff` (below). Sent to every voice session, kept until acked; replaced on a reminder, cleared (`update_cleared`) when it ends | the link, see *Android app* |
| The session's live view (canvas) | The one banner (0.4.10): what to do, *Take control* (it toggles to *Stop control*; the header's own button hides meanwhile), *Dictate secret* (the panel's secure dictation for that session), *Done, hand back*. A reminder changes its title ("Reminder: the assistant is still waiting for you") | |
| Agent panel (browser, installed PWA, UPA Desk shell) | Nothing on screen while it is in view: no card, no toast, no updates pill (the phone's update of kind `handoff` is left out of the panel's updates), and the dictation float stays away while the banner is there. Only while the panel is out of sight: a system notification (the Desk shell's `notify`, else the browser's `Notification` where already allowed; not inside the launchpad, which notifies itself), one per hand-off, a reminder replacing it (same tag) | `?handoff=<id>` on the panel |
| Launchpad (PWA) | `browser-handoff` event to whoever may open the agent: a toast with *Open* and a system notification through the service worker (a click focuses the app, or opens the link) | `/?handoff=<id>#<agent>`: selects the agent and posts `upa:browser-handoff` to its panel |
| Chat | ONE quiet event line for the hand-off's whole life, with *show the live view* while it waits; reminders, a second ask and the end (handed back, timed out, withdrawn) change it in place (`chat.update`) | `openHandoff` |

Opening the link on a device: the panel shows the canvas (on a phone, the Canvas tab), focuses the session's live view
item and asks it (`postMessage {upa: "browser-handoff-take", id}`) to take control. The live view shows a bar with the
reason and *Done, hand back*; its own button reads *Stop control* while a hand-off waits.

When a hand-off ends (handed back on any device, timed out or withdrawn) each open live view tells its backend
(`POST api/handback?session=` of the web-browser app): it lets go of any mouse button still pressed in the page and of
take-control, and starts the view's DevTools connection afresh (new screencast, new input). The backend also restarts
the screencast on every new document, makes the connection again when a navigation brings no frame within 3 s
(`WEB_BROWSER_STALE_MS`), and when an input event isn't answered within 2.5 s (`WEB_BROWSER_INPUT_MS`) it reconnects
and sends the event once more; with no viewer left, control is released. (0.4.10: the live view used to stay on the old
page after a hand-off while the session moved on, with every click timing out.)

## Routes

| Route | Auth | |
|---|---|---|
| `GET /api/browser-handoffs[?status=waiting]` | panel cookie | the hand-offs, newest first |
| `GET /api/browser-handoffs/<id>` | panel cookie | one |
| `POST /api/browser-handoffs/<id>/done {note?}` | panel cookie (the live view is on the panel's origin) | hand back; idempotent |
| verb `browser_handoff {session, reason, item_id?, target_id?, remind_min?, timeout_min?}` | tools only | |
| verb `browser_handoff_cancel {session}` | tools only | |
| `POST /agent-api/browser-handoff {id, session, reason, status, reminders}` (launchpad) | the agent's launchpad token | turned into the `browser-handoff` event; nothing is stored |

## Android app (separate repo): what to do with a hand-off update

The `update` event of the voice session gains an optional field:

```json
{"type": "update", "id": "u3k9…", "kind": "handoff", "title": "Professional",
 "text": "I need you in the browser: solve the CAPTCHA on the login page",
 "detail": "Open the live view of browser session \"main\", do what's needed, then tap \"Done, hand back\".",
 "source": "Browser · main", "approvals": [],
 "handoff": {"id": "bh4f2k1x", "session": "main", "reason": "solve the CAPTCHA on the login page",
             "link": "/?handoff=bh4f2k1x", "agent": "professional"}}
```

1. Show it as a **high-importance** notification (like `kind: "approval"`), on its own channel "Browser needs you"
   (default on), with the `text`; don't auto-play it aloud over the user (it is a call to act, not news).
2. Tapping it opens `WebAppActivity` at `<launchpad server URL>/?handoff=<handoff.id>#<handoff.agent>` (the launchpad
   selects the agent and its panel opens the live view in take-control mode). For a standalone agent (no `agent`):
   `<agent URL><handoff.link>`.
3. `update_cleared` with its id removes the notification (handed back, timed out or withdrawn on any device). A
   reminder arrives as a new update (the old one is cleared first).
4. Older apps ignore the extra field and show it as an ordinary update; nothing breaks.
