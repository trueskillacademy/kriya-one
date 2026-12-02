# Phone actions from the Kriya app (item 81, app side)

While the user talks to an agent from the Kriya Android app, the agent can have the app do Google-Assistant-style
tasks on the phone: alarms, timers, reminders, calls, SMS and WhatsApp messages, navigation, music, opening an app,
the flashlight, do-not-disturb and the volume. The app does them itself with Android intents and system APIs. Nothing
drives the phone's screen. That's the USB bridge's job (part A); the app's old "agent mode" is gone, see the
app's CHANGELOG.

```
 user: "set an alarm for 6:30"          agent (master)                         Kriya app (voice session)
  ── take ──► voice session ──► inbox ──► phone_action({action:"alarm",      ──► {type:"action", id, action, params, confirm}
                                          params:{time:"06:30"}})                  AlarmClock.ACTION_SET_ALARM (no UI)
                                          ◄── {ok, status:"done", say} ◄──────── {type:"action_result", id, status:"done",
  ◄── SAY: Alarm set for 6:30. ◄──────── reply                                      say:"Alarm set for 6:30."}
```

## The verb

`phone_action({device?, action, params})` (master only; `server/phoneaction.ts`). `device` is a device id or name,
and defaults to the phone the running turn's user spoke from. Failing that, it's the only connected app that runs
actions, or the most recently used one. The result is the app's first answer plus `device` and `next` (what the
agent should do now):

| status | meaning |
|---|---|
| `done` | done; `say` is the confirmation ("Alarm set for 6:30."), which the agent uses as its SAY line |
| `confirm` | a call or message: the app shows a confirm sheet (recipient, text, big Confirm / Cancel); the agent ends its turn with `say` |
| `choose` | the contact name matched several numbers: a choice list (`choices`); the user taps or says which |
| `permission` | the app is asking for a runtime permission first and continues once it's granted |
| `cancelled`, `failed`, `unsupported` | with `message` (and `code`) |

Refusals before anything reaches the phone: `bad_params` (the schema below), `no_app` (no app connected, or not the
named device), `app_too_old` (an app without actions), `timeout` (no answer within 30 s, `UPA_ACTION_TIMEOUT_MS`).

## The schema

Each action is `{action, params}`, the shape of part A's schema (`docs/phone-action.schema.json`, the USB bridge's
`device_*` quick actions; `docs/PHONE-ACTIONS-BRIDGE.md`). The zod source of truth here is `ACTION_PARAMS` in
`server/phoneaction.ts`. Unknown fields are refused. Each side takes the other's names: the bridge maps these (its
`x-aliases`), and `normalizeAction` here maps part A's `message {app}` → `sms` / `whatsapp`, `play` → `play_music`,
`toggle {what, value}` → `flashlight` / `dnd` / `volume`, `reminder {text, when, minutes}` → `{title, at,
minutes_before}`, `timer {duration "10m"}` → `{seconds}` and the modes drive / walk / bike. The app runs only
absolute reminder times (the server doesn't know the phone's clock), only alarm `set`, and no brightness.

| action | params | runs |
|---|---|---|
| `alarm` | `time` "HH:MM" (24 h), `label?`, `days?` [mon…sun] | at once |
| `timer` | `seconds` 1–86400, `label?` | at once |
| `reminder` | `title`, `at` "YYYY-MM-DDTHH:MM" (the phone's local time), `minutes_before?` (default 0), `notes?` | at once (a calendar event with an alert) |
| `call` | `contact` (a name) or `number` | after a confirm |
| `sms`, `whatsapp` | `contact` or `number`, `text` | after a confirm |
| `navigate` | `destination`, `mode?` driving/walking/bicycling/transit | at once (Maps) |
| `play_music` | `query`, `artist?`, `album?` | at once (MEDIA_PLAY_FROM_SEARCH) |
| `open_app` | `app` (its label on the phone, or its package) | at once |
| `flashlight` | `on` | at once |
| `dnd` | `on` | at once (needs the do-not-disturb access the first time) |
| `volume` | `stream?` music/ring/alarm/notification/call, and `level` 0–100 or `change` up/down/mute/unmute | at once |

## The voice session (protocol additions, docs/voice-session.md)

- App → server, in `config`: `actions: ["alarm", …]`, the actions this app runs. Without it the session has none.
- Server → app: `{type: "action", id: "pa_…", action, params, confirm}`.
- App → server: `{type: "action_result", id, status, say?, message?, choices?, quiet?}`. The first one answers the
  verb. Later ones (after a confirm, a choice or a permission) go in the chat as an event and are spoken in the
  session (`say` with `action: id`) unless `quiet` (a call: nothing spoken over the dialler).
- While a confirm sheet or choice list is up (5 min at most), a **short** spoken answer is decided in the session
  without going to the agent (`classifyReply`): "yes" / "okay go ahead" / "send it" → confirm, "no" / "cancel" →
  cancel, "the second one" / "2" / "work" → that choice. The server sends `transcript` (with `action: id`), then
  `{type: "action_decision", turn, id, decision: "confirm"|"cancel"|"choose", choice?}`, then `done`. Anything
  longer goes to the agent as usual.

## On the phone

`com.kriya.voice.actions` in kriya-android: `ActionSpec` (parsing, the same rules), `IntentBuilder` (intents,
unit-tested), `ActionRunner` (permissions, contacts lookup, the system calls), `ConfirmSheetActivity` (the confirm
sheet and the choice list). Runtime permissions are asked on first use, with a sentence saying why: CALL_PHONE and
READ_CONTACTS (calls, messages to a name), WRITE_CALENDAR and READ_CALENDAR (reminders), do-not-disturb access
(the system's settings page). SET_ALARM is a normal permission.
