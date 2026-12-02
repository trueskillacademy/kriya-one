# Phone quick actions on the bridge (item 81, part A)

The agent does assistant-style tasks on the user's phone: "set an alarm for 6:30", "remind me to call the bank
tomorrow at 10", "call Asha", "WhatsApp Ravi I'm late", "navigate to MG Road", "play lofi", "turn on Do Not
Disturb". There is one verb per task. The same `{action, params}` object works on both carriers:

- **Part A** (this doc): the phone bridge (`kriya-host phone-bridge`, PHONE-LINK.md section 9), op `action`, through
  adb. The code is `host/pb_actions.go` and the tool side is `tools/android-device/lib/actions.mjs`.
- **Part B**: the Kriya Android app (ws/b19-app-actions, its own `docs/PHONE-ACTIONS.md`), verb `phone_action`.
  The schema is [`phone-action.schema.json`](phone-action.schema.json). Part B names a few actions differently
  (below), and the bridge accepts those names too.

Intents and content providers come first. UI taps are used only where Android offers nothing else, and the table
says where.

## The verbs

| verb (`action`) | params | how (bridge) | read back |
|---|---|---|---|
| `device_alarm` (`alarm`) | `time` HH:MM, `label?`, `days?` [mon…sun], `op?` set\|list\|dismiss | `AlarmClock.ACTION_SET_ALARM` with HOUR, MINUTES, MESSAGE, DAYS (`--eial`) and `SKIP_UI`. list: the next alarm clock (Android has no shell list of the Clock app's alarms). dismiss: `ACTION_DISMISS_ALARM` by time, label or next. | `dumpsys alarm`, "Next alarm clock" |
| `device_timer` (`timer`) | `seconds` or `duration` ("10m", "1h30m"), `label?` | `ACTION_SET_TIMER` with LENGTH and `SKIP_UI` | a Clock notification (`dumpsys notification`) |
| `device_reminder` (`reminder`) | `text`, `when`, `minutes?` (alert before) | **provider**: `content insert` into `calendar/events` (the primary owned calendar, 30 min, `hasAlarm`), then `calendar/reminders` (method alert). **Fallback**, when the provider refuses the shell: `ACTION_INSERT` prefilled, then a tap on **Save**. The answer says which (`path`). | the event and its reminder row (`content query`); fallback: the editor closed |
| `device_call` (`call`) | `contact` or `number` | the contact is looked up through `content://com.android.contacts/data/phones` (`display_name LIKE`, SQL and shell quoted). An exact name wins; one number in two spellings counts once. Several matches give `candidates`. Then `ACTION_CALL tel:…`, **approved only**. | `dumpsys telephony.registry` `mCallState` |
| `device_message` (`message`) | `contact`/`number`, `text`, `app` sms\|whatsapp | sms: `ACTION_SENDTO smsto:` with `sms_body`. whatsapp: `https://wa.me/<digits>?text=…` in `com.whatsapp` (or w4b); a national number gets the SIM country's code. Then the **Send tap**, only when the box holds the text. **Approved only.** | the text is in the conversation and no longer in the box |
| `device_navigate` (`navigate`) | `destination`, `mode?` drive\|walk\|bike\|two_wheeler\|transit | `google.navigation:q=…&mode=d/w/b/l`; transit opens a Maps directions URL in Maps | Maps in front |
| `device_play` (`play`) | `query`, `app?` youtube_music\|spotify | `MEDIA_PLAY_FROM_SEARCH` with `query` and focus, `-p` the app (default: the first one installed) | `dumpsys media_session` state 3 (playing) |
| `device_toggle` (`toggle`) | `what` flashlight\|dnd\|volume\|brightness, `value` | dnd: `cmd notification set_dnd` (on = priority only). volume: `cmd media_session volume --stream 3` (%, up, down, mute). brightness: `settings put system screen_brightness(_mode)` (%, auto). flashlight: **the Quick Settings tile** (Android has no shell command for the torch). | `zen_mode`, `--get`, `settings get`, the tile's checked state |

## Part B's names on the bridge

`normalizeAction` (host/pb_actions.go) maps the Kriya app's vocabulary (`ACTION_PARAMS` in server/phoneaction.ts)
onto the bridge's, so either side's `{action, params}` runs here:

| part B | the bridge |
|---|---|
| `sms` / `whatsapp` {contact\|number, text} | `message` {…, app} |
| `play_music` {query, artist?, album?} | `play` {query: "query artist album"} |
| `flashlight` / `dnd` {on} | `toggle` {what, value: on\|off} |
| `volume` {stream?, level\|change} | `toggle` {what: volume, stream, value}; streams music/ring/alarm/notification/call |
| `reminder` {title, at, minutes_before?, notes?} | `reminder` {text, when, minutes} (notes dropped) |
| `navigate` mode driving/walking/bicycling | drive/walk/bike |
| `open_app` | not a quick action here: `not_supported` (use device_open) |

## Answers

- **Success:** `{line, done: true, action, …}`. `line` is one short sentence, for example
  `alarm set for 06:30 'walk' (Mon, Wed, Fri) (checked: next alarm Mon 06:30)`. When something can't be read back,
  the line says so ("not read back: …"); it never claims more than it checked.
- **Nothing outward happened:** `done: false`, with `ambiguous` + `candidates` [{name, number, type}] or
  `needsApproval` + `to`, `number`.
- **Errors** keep the PHONE-LINK shape `{code, message}`:
  - `bad_args`;
  - `not_found` (no app takes the intent, no such contact, no Send button, the box does not hold the text);
  - `policy_blocked` (the phone refused, or kept its value: the work policy);
  - `locked`;
  - `sensitive_screen`.

## Approvals (call, message)

Calls and messages are outward. The tool:

1. Sends the action without `approved`. The bridge resolves the recipient and answers `needsApproval`; nothing has
   been dialled, opened or tapped yet.
2. Without `approval_id`, says how to ask, naming who: `request_approval({title: "Call Asha Kumar (+91 …)",
   action: "android-device.call", target: "Asha Kumar"})`. Messages use `"android-device.send"`, with the text in
   the details.
3. With `approval_id`, runs `outward_check` for that target (the resolved name, or the number). Only then does it
   send `approved: true`.

The bridge refuses unapproved calls and messages on its own as well (defence in depth). An ambiguous name never
reaches step 2.

## What the phone's policy blocks

The user's Pixel has a work policy. The bridge does not guess what it blocks: it reads the value back. A value that
did not stick answers `policy_blocked` with a plain line. Places that may hit it are DND, brightness (if
`DISALLOW_CONFIG_BRIGHTNESS`) and volume (`DISALLOW_ADJUST_VOLUME`). The calendar provider may refuse the shell,
which triggers the intent fallback. The contacts query may refuse too; then give the number. The real-phone checklist
in the batch notes records what the Pixel actually allows.
