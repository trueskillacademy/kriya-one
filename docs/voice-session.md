# Voice session API

A headless way to talk to an agent: press a button, speak, and hear the reply, without the web panel. The phone app
(UPA Voice, Android, sideloaded) is the first client; `scripts/voice-session-client.mjs` is a command-line one.

```
phone ── wss://<machine>.ts.net:179xx/api/voice/session (device token) ──▶ tailscale serve ──▶ upa agent :79xx
  │  start · audio frames · stop · cancel · answer · repeat · follow                │ Granite ASR → inbox "(spoken)"
  ◀── listening · transcript · thinking · say ♪ · reply · reply_part ♪ · approval ♪ · handoff · done │ turn → SAY line → Magpie TTS
```

## Where it is

Each agent serves it at **`GET /api/voice/session`** (WebSocket upgrade) on its own address. The launchpad does
not proxy agents: every agent has its own HTTPS twin from `tailscale serve` (agent port P → `https://<machine>.<tailnet>.ts.net:P+10000`),
and `tailscale serve` passes WebSocket upgrades through. So the app connects to the agent's HTTPS URL directly, e.g.
`wss://<machine>.<tailnet>.ts.net:18810/api/voice/session`. A standalone upa works the same at its own URL.

## Authentication: device tokens

A device token looks like `upad_<43 base64url chars>`. Send it as `Authorization: Bearer <token>` on the upgrade
request (the Android app does), or as `?token=<token>`, or as a WebSocket subprotocol `upa.token.<token>` (browsers
can't set headers). Without a token, the panel's login cookie is accepted too (a page of the panel itself).
Refused upgrades get a plain HTTP `401`.

**Issuing (launchpad).** Launchpad → ⚙ Settings → **Devices** → name → **Add device**. The token is shown **once**,
with *Copy token*, *Copy setup link* and *Open in UPA Voice* (`upavoice://setup?launchpad=<url>&token=<token>`; opened
on the phone, it fills in the app's settings). The launchpad keeps only `sha256:<hex>` in `_launchpad/devices.json`
(0600) and writes the list (ids, names, hashes) to every agent's `run/devices.json`, mounted read-only at
`/run/upa/devices.json`. The upa server re-reads that file when it changes, so a new or revoked device takes effect
at once, on every agent: one token follows the user through handoffs. **Revoke** removes it everywhere. Settings
shows when each device was last seen (by the launchpad's device API). Those are admin devices (owner/admin only).

**Staff pairing (the Kriya app).** Every signed-in user has **My account → Kriya app on your phone**: a QR code of
`kriya://setup?server=<launchpad url>` (no token in it) and the list of their own phones, each with **Revoke**. The app
scans it (or the user types the address), signs in with the staff account (`POST /api/login`, or the PIN with
`POST /api/login/pin`), then pairs itself with `POST /api/me/devices` and keeps the token. Such a device has an
**owner** (the user): it goes only into the `run/devices.json` of the agents that user may open (their own, those
shared with them; every agent for an owner/admin), and it stops working (401, gone from every agent) while the user is
disabled, and for good when the user is deleted. Sharing, a transfer, a new agent and a role change rewrite the
agents' lists at once. At most 5 per user (and 20 devices in all).

| Launchpad route | Auth | |
|---|---|---|
| `GET /api/devices` | cookie, owner/admin | `{devices: [{id, name, createdAt, lastSeen, owner: {id, name, login} \| null}]}`: all devices, staff phones too |
| `POST /api/devices {name}` | cookie, owner/admin, same origin | `201 {device, token, launchpad, link, kriyaLink}`: the only time the token is returned; `kriyaLink` is `kriya://setup?server=<url>&token=<token>` |
| `DELETE /api/devices/:id` | cookie, owner/admin, same origin | revoke any device |
| `GET /api/me/devices` | cookie | `{devices: [...]}`: the signed-in user's own phones |
| `POST /api/me/devices {name}` | cookie, same origin | `201 {device, token, launchpad, link}` (`link`: `kriya://setup?server=<url>`); `400` no name or 20 in all, `409` 5 of yours already, `401` not signed in. Audit `device.pair` |
| `DELETE /api/me/devices/:id` | cookie, same origin | `{ok, device}`; `404` unless it is one of yours. Audit `device.revoke` |
| `GET /api/device/agents` | device token | `{device, user?, agents: [{id, name, status, url, localUrl, owner: {id, name} \| null, mine, shared}], active}`: the app's agent list; `url` is the agent's HTTPS address. For a user's phone: only the agents they may open, `user: {id, name, login}`, `mine` (theirs), `shared` (shared with them), `active` their own last-open agent (or null); for an admin device every agent and the install-wide active one. `401`: unknown, revoked, or its user disabled/deleted |

A throwaway launchpad to test the app against (no Docker, no Claude; an owner, a staff member with a PIN, an agent of
each): `node launchpad/test/devices-fixture.ts --port 7930` prints its URL and credentials as JSON and serves until
Ctrl-C.

**Issuing (standalone upa).** `node scripts/device-token.ts add "Pixel 8"` prints a token and stores its hash in
`$UPA_HOME/state/devices.json`; `list` and `revoke <id|name>`. The server reads both lists:
`UPA_DEVICES_FILE` (default: `devices.json` next to `UPA_PEERS_FILE`, i.e. `/run/upa/devices.json` under the
launchpad) and `$UPA_HOME/state/devices.json`.

## Messages

Text frames are JSON objects with a `type`. Binary frames carry audio: from the client, the recording while
listening; from the server, exactly one binary frame follows every JSON event that has an `audio` field
(`{"mime": "audio/webm", "bytes": 9478}`). Every event about a turn carries `turn` (`t1`, `t2` … per connection).

### Client → server

| type | fields | |
|---|---|---|
| `config` | `reply_format` `"opus"` (default; WebM/Opus 24 kbps) or `"mp3"`, `voice` (Magpie voice id), `summary` (bool: also speak a short summary of the rest of the reply), `approval_hint` (spoken after an approval title, e.g. `"Press next for yes, previous for no."`), `reply_window` (seconds, 0–3600, or `null` for the server's default: see [Background updates](#background-updates)) | any time; also accepted on `start` |
| `start` | `format`: `pcm16` (16-bit LE mono; `rate` 16000 or 48000, also 8000/22050/24000/44100), `wav`, `ogg` (Ogg/Opus) or `webm` (WebM/Opus); optional `answer: {id, decision}` (this take is the comment for that approval); optional `attachments` (see [Attachments](#attachments)); optional `take` (the take's id, 8–100 of `[A-Za-z0-9_:.-]`: see [One take, one agent](#one-take-one-agent)) | stops any reply being spoken (**barge-in**), then `listening` |
| *binary* | audio bytes, in order | only while listening; one take is at most `max_take_s` (UPA_VOICE_MAX_TAKE_S, 20 minutes by default; PCM at its rate for that long, 38 MB at 16 kHz). The client stops and sends there (warning the user 2 minutes before); a take still going 3 s later, or over the size, is stopped and sent by the server (`transcribing` with `reason: "max_length"`), never dropped |
| `stop` | `attachments`? (files added during the take, merged with the start's) | end of the take: `transcribing` → `transcript` → `thinking` …; a stop for a take the server already stopped at its limit is ignored |
| `cancel` | `interrupt` (bool, also press Esc in the master's turn) | while listening: drop the take, only that (no `hush`: earlier turns still answer); while speaking: stop; while thinking: don't speak that reply (it still lands in the chat). → `cancelled`, `done` |
| `text` | `text`, `attachments`?, `take`? | as if said (no speech recognition) |
| `answer` | `id`, `decision` `"approve"`/`"changes"`, `comment`? | decide a pending approval (spoken); the master's turn about it is spoken like any reply |
| `repeat` | | speak the last reply again (`reply_part` with `repeat: true`) |
| `follow` | | speak the next turn that answers a spoken item this connection didn't send: used after a handoff (also catches a turn that is running, or a handoff turn that ended in the last 90 s) |
| `update_ack` | `id` or `ids` | the user saw or dismissed these updates: cleared on the server and on every other device (`update_cleared`) |
| `play_update` | `id` or `ids`, or neither for all pending | speak them in order (`playing`, `reply_part` ♪ with `update`, then any of their approvals still pending, `done`); cleared once all is sent. Ids a panel is playing, or already played, are skipped (see [Who plays an update](#background-updates)) |
| `ping` | `t`? | → `pong {t, state}` (the server also sends WebSocket pings every 25 s) |

### Server → client

| type | fields | |
|---|---|---|
| `hello` | `protocol` (1), `session`, `agent {id, name}`, `device {id, name}`, `approvals [{id, title}]` (pending now), `formats`, `features` (`["updates", "reply_window", "max_take"]`), `reply_window` (the server's default, seconds), `max_take_s` (the longest take, seconds) | on connect; then one `update` (with `queued: true`) per pending update |
| `hush` | `reason` (`barge-in`, `cancel`, `answer`, `repeat`, `play`) | stop playing anything queued; a turn cut short by a barge-in gets no `done` (audio already received for it should be dropped by the client) |
| `listening` | `turn`, `max_take_s` | recording |
| `transcribing` | `bytes`; `reason: "max_length"` when the server stopped the take; `part`, `parts` | the audio is all here. A long take the recogniser can't take in one request is transcribed in pieces cut at pauses: one more `transcribing` per piece done (the client's not-landed timer waits) |
| `transcript` | `text`, `chat_id`, `inbox_id`, `attachments [{name, path}]`? | final; the text is now in the chat (as a spoken user message with the device name) and in the master's inbox as `[you (spoken) · hh:mm]` (the server's local time). `attachments`: the files that went with it (absent when none); `text` may be empty when there are files |
| `thinking` | `state` `queued` (waiting for the master) / `working` (its turn is running) | |
| `say` ♪ | `text` | a progress note (`say` verb) during that turn |
| `reply` | `say`, `summary`, `text`, `unasked`? | the turn's final reply: the SAY line, the spoken summary (if asked), the full text. `unasked: true`: a turn this connection didn't start, spoken because the user talked here within the window |
| `reply_part` ♪ | `part`, `parts`, `text` | the spoken reply sentence by sentence (the SAY line's parts, then the summary's), in order |
| `approval` ♪ | `id`, `title`, `text` | an approval the turn asked for: "Approve *title*? *hint*" |
| `approval_pending` | `id`, `title` | an approval asked for outside this connection's turns (no audio) |
| `update` | `id`, `ts`, `title`, `text`, `detail`, `kind`, `source`, `approvals [{id, title}]`; `queued`, `stale` on reconnect | a background update (no audio): see below |
| `update_cleared` | `ids` | acked or played (here or on another device): remove their notifications |
| `playing` | `turn`, `ids`, `skipped?` | `play_update` started with `ids` (only the ones it got); its `reply_part`s carry `update`. `skipped`: asked-for ids it won't play (another device is playing them, or they were played or acked already) |
| `answered` | `id`, `decision`, `comment` | after `answer` or an answer take |
| `handoff` | `agent {id, name, url}`, `spoken`, `turn`? | the user was handed over to another agent (a handoff that switches the user's screen; not one with `switch: false`): reconnect to the target with the same token. With `turn`: this connection's turn did it (sent after its reply, before `done`); without: it happened elsewhere (the panel, another device) and comes at once. Send `follow` after a turn of yours or when `spoken`. With `switched: true` (and `spoken: false`): no handoff, the user put that agent on screen in the launchpad; same reconnect, so the phone talks to the agent the user is looking at (a take or turn under way finishes here first) |
| `following` | `turn`? | |
| `cancelled` | | |
| `done` | | the turn is over (all its audio sent) |
| `error` | `code`, `message` | `no_speech`, `asr`, `tts`, `attachment` (some attachments were unknown, or over 20, and left out; the take goes on), `turn` (ended early), `approval`, `bad_message`, `bad_format`, `not_listening`, `duplicate_take` (that `take` id was already accepted, here or by another agent: nothing was queued), `nothing` (repeat or play with nothing to say; for play, `skipped` lists the ids another device holds or that were played already), `internal` |
| `pong` | `t`, `state` | |

### A turn

```
→ {"type":"start","format":"pcm16","rate":16000}          ← {"type":"hush","reason":"barge-in"}
                                                            ← {"type":"listening","turn":"t1"}
→ <binary PCM> × n
→ {"type":"stop"}                                          ← {"type":"transcribing","turn":"t1","bytes":50572}
                                                            ← {"type":"transcript","turn":"t1","text":"What is on my canvas today","inbox_id":"i…"}
                                                            ← {"type":"thinking","turn":"t1","state":"queued"}
                                                            ← {"type":"thinking","turn":"t1","state":"working"}
                                                            ← {"type":"say","turn":"t1","text":"Looking into it.","seq":1,"audio":{"mime":"audio/webm","bytes":3700}} + <binary>
                                                            ← {"type":"reply","turn":"t1","say":"Two drafts are waiting for you.","summary":null,"text":"…"}
                                                            ← {"type":"reply_part","turn":"t1","part":0,"parts":1,"text":"Two drafts …","audio":{…}} + <binary>
                                                            ← {"type":"approval","turn":"t1","id":"a1x","title":"Publish the weekend post","audio":{…}} + <binary>
                                                            ← {"type":"done","turn":"t1"}
→ {"type":"answer","id":"a1x","decision":"approve"}        ← {"type":"answered","turn":"t2",…} … reply … {"type":"done","turn":"t2"}
```

## Attachments

A take (or a typed `text`) can carry files, e.g. photos taken while talking. Upload each one first:

```
POST /api/voice/upload
Authorization: Bearer <device token>        (or the panel cookie, without a token)
x-filename: <URI-encoded file name>
<raw bytes>                                 (content-type is ignored)
→ 200 {"id": "u4k2x9a-photo.jpg", "path": "/…/uploads/u4k2x9a-photo.jpg", "name": "photo.jpg", "size": 183422}
```

The name is sanitised like the panel's `/api/upload` (`path.basename`, anything but letters, digits, `_ . ( ) -` and
spaces becomes `_`) and the file is stored as `$UPA_HOME/uploads/<id>`. At most **25 MB** a file (`413` beyond);
`401` for a missing, unknown or revoked token. Then name them in `start`, `stop` or `text`:

```
{"type":"start","format":"pcm16","rate":16000,"attachments":[{"id":"u4k2x9a-photo.jpg","name":"photo.jpg"}]}
{"type":"stop","attachments":[{"id":"u7b1c0d-receipt.jpg","name":"receipt.jpg"}]}
```

An entry is `{id, name}` (an upload's id: a plain file name in uploads/, no `/` or `..`) or `{path, name}` (a file the
panel may read, as for `/api/chat`). The stop's are merged with the start's (the phone adds photos during the take
and sends them with its stop); duplicates count once; at most 20. Unknown ones are left out with an `attachment`
error, and the take goes on. When the turn is submitted the chat message gets `meta.attachments [{path, name}]` and
the inbox item is the transcript plus `\n\nAttached files:\n- <absolute path>` per file, exactly like the panel's
`/api/chat`; `transcript` echoes them as `attachments [{name, path}]`. A take with files but no words (too short, or
an empty transcript) is still sent, with only the files; an answer take (`answer`) ignores them. A cancelled take
drops them on the server: the client keeps them staged.

## Nothing is spoken over a take

While the user records, the session keeps sending what it has to say: reply parts of an earlier turn, `say` progress
notes, an unasked reply in the conversation window, approvals, a Repeat. **The client holds that audio** and plays it,
in order, once the take is over: after a send, when the take has landed (its `transcript`, or an error / not-landed)
and, if the turn starts on it at once (`thinking` `working` within about a second), after its thinking cue; after a
cancel, right away. There is no "sent" or "received" sound (0.6.0): after a take the user hears only the thinking cue,
or the not-landed tone. Holding is on the client because only it knows when its own cues
have played; the server needs no state for it. A reply already playing when a take starts is cut by the `start`'s
`hush` (barge-in) and not played again (`repeat` still says it); a `hush` during a take (a `repeat`, a `play_update`)
drops what was held before it, as for anything queued. A `cancel` while listening drops only the take, so what is held
still plays. The web panel does the same with its own replies: `speak()` waits while a take is recorded or sent, then
plays after the thinking cue.

## How a turn is matched to its reply

The transcript is queued with `enqueue('you (spoken)', text)` like the panel's voice messages, so the master answers
with a `SAY:` line (its CLAUDE.md asks for that). Only that line is spoken; it goes on in the next line only when it was
broken in the middle of its sentence, never past a blank line or into a list, table or code (`splitSay`,
`server/voice.ts`). The master loop emits `turnEvents` `start`/`end` (`server/inbox.ts`)
with the inbox items each turn carried; the session waits for the turn that contains its item. If other items were
drained into the same turn, the one reply answers them all. If the prompt never reached Claude (`sent: false`), the
items go back to the inbox and the session keeps waiting. Progress notes (`say`) and new approvals seen on the bus
while that turn runs are spoken; approvals after the reply. Several connections can be open at once (phone and
laptop): each speaks only its own turns. Panels don't read those replies aloud either: what a turn says carries
`meta.origin` (the `voice:<session>` or `panel:<tab>` that queued its items), and a panel tab auto-reads only its own.

Spoken: the SAY line in parts (`ttsParts`), plus with `summary` the first sentences (≤ ~240 characters) of the rest.
A reply with no SAY line is spoken from its start (three parts at most). Parts are synthesised ahead of playback
and sent in order. **At most 2 TTS requests run at once** across everything a server asks Magpie (voice sessions and
the panel's `/api/voice/tts`, `UPA_VOICE_TTS_CONCURRENCY`): the TTS service is shared by every agent, and under
overload its text-normalisation process pool can die (`BrokenProcessPool`, every `/v1/tts` then answers 422 until the
service is restarted; `/health` stays ok). A 422 isn't retried (the error is "Speech server is busy"); a network
error or other 5xx is retried once. Each (voice, format, text) is made once and kept for 5 minutes, so a panel playing
the same reply gets the session's audio. Cancelled speech (barge-in, cancel, a closed connection) is dropped at
Magpie. Test clients should keep to the same limit.

## Background updates

The agent also talks on its own: a worker finished, stalled or asks, a handoff came in, a tool reported. While the user
is in a conversation those replies are spoken right away; after a quiet spell they are **background updates**: not
spoken anywhere, but sent to every connected device to show as a notification, and kept until someone plays or
dismisses them.

**The conversation window.** The server remembers the user's last activity (`noteActivity` in `server/inbox.ts`): an
item they queued (`you`, `you (spoken)`, `approval`, `canvas …`) from any client, and on a voice session also `start`,
`answer` and `play_update`. Each activity keeps the client it came from (`panel:<tab>`, `voice:<session>`) and that
client's window: the session's `reply_window`, else `UPA_VOICE_REPLY_WINDOW_S` (default 60 s). When a turn's reply is
posted, the turn is classified (`classify`):

1. it carries an item a connected client queued → that client's (as before: `meta.origin`, spoken by whoever asked,
   however long the turn took; a voice session that has disconnected doesn't count);
2. it carries an item the user queued without an origin (a canvas page, an old client) → unclassified, as before;
3. the last activity is within its window → the client that was active (`meta.origin: [that client]`): a voice session
   speaks it as a `reply` with `unasked: true` (unless the user is recording or waiting for their own reply), a panel
   tab in a voice conversation reads it;
4. otherwise → **background**: the chat messages carry `meta.background: true` and the reply `meta.update: <id>`; no
   client reads them aloud, and an update is made. Except a result the user is waiting for (below).

**Results the user is waiting for.** "Push to prod" starts a deploy in the background; the master says so and ends its
turn, and the result comes in a later turn (a task notification, a worker finished, a watchdog check), often minutes
after the window. That reply belongs to the conversation, so the master marks such work with
`watch({id, what, check_by?, until?, awaited?})` and reports it in the turn where it calls `unwatch(id)`:

- A watch made in a turn that carries a user item (`you`, `you (spoken)`, `approval`, `canvas …`) is **awaited** by
  default and keeps the origin of the most recent one (`panel:<tab>`, `voice:<session>`, or `null` from somewhere
  without a name); `awaited: false` opts out. Made in a turn without a user item (watchdog, worker, handoff) it is not
  awaited unless the master says `awaited: true` (then the origin of the user's last activity). Re-registering the same
  id keeps its `awaited` and origin. An awaited watch without `check_by` is flagged after 15 min, and the digest marks
  it "(the user is waiting for this)".
- The turn that unwatches an awaited watch, if it would be background (rule 4), is that origin's instead:
  `meta.origin: [origin]`, no `meta.background`, no update and no notification. A voice session speaks it as a
  `reply` with `unasked: true` (same rules as rule 3), a panel tab in a voice conversation reads it. From then on the
  window counts from the reply (`noteActivity(origin)`), so follow-ups stay in the conversation. Rules 1–3 still win
  (the user talking on another device right now hears it there). Origin `null`: unclassified, as rule 2.
- The origin isn't there (the voice session disconnected; the panel tab's event stream, `GET /api/events?tab=<id>`,
  isn't open, which is also every tab of a server that restarted since the watch was made; or the tab is hidden): the
  user's most recently active client that is there and in view takes over (`successor()` in server/inbox.ts: the latest
  stream opened, focus gained or item queued; a panel tab says when it comes into view, goes out of it or gets the
  focus with `POST /api/panel/active {visible, focused}`; with staff accounts only the same person's tabs). With none,
  rule 4: a background update with its notification.
- Asked by voice (the item was `you (spoken)`, or came from a voice session: the watch keeps `spoken: true`), the reply's
  meta says `awaited: "spoken"`: the panel tab in `meta.origin` reads it aloud even when it isn't in a voice conversation
  (a new tab after a reload never is), then goes on by voice.

**An update.** `{type: "update", id, ts, title, text, detail, kind, source, approvals}`: `title` is the agent's name
("Professional"); `text` the line to speak (the SAY line, else the reply's first sentence, ≤ 160 characters); `detail`
the rest of the reply (≤ 2000 characters); `kind` is `approval` when the turn asked for an approval (high importance),
else `worker` when a worker started the turn, else `info`; `source` what started it (`Worker "seo" finished: done`,
`Handoff from "Work"`; `(+n)` when more items came together).

**Delivery.** Every connected session gets the `update` live. Updates stay pending on the server
(`$UPA_HOME/state/updates.json`, 30 at most, 24 h at most) until a client sends `update_ack` or plays them, and each
new connection gets all pending ones right after `hello` with `queued: true` and `stale` (older than 6 h: list it, don't
notify). Clients dedupe by `id` (a reconnect sends again what was already shown). When one device acks or plays an
update, the others get `update_cleared`. Old clients ignore `update`, `update_cleared`, `playing` and `skipped`.

**Playing.** `play_update` (all pending, or the given ids) speaks each update's text in order as `reply_part`s with
`update: <id>`, then the approval prompt of any of its approvals still pending (so the clicker can answer it), then
`done`; `repeat` says it again. The client can also fetch the audio itself from `/api/voice/tts`.

```
(quiet for 2 minutes; a worker finishes; its turn ends)    ← {"type":"update","id":"u3k9","ts":"…","title":"Professional","text":"The SEO report is ready.","detail":"…","kind":"worker","source":"Worker \"seo\" finished: done","approvals":[]}
(the user presses ▶ Play on the notification)
→ {"type":"play_update","id":"u3k9"}                       ← {"type":"hush","reason":"play"}
                                                            ← {"type":"playing","turn":"t4","ids":["u3k9"]}
                                                            ← {"type":"reply_part","turn":"t4","part":0,"parts":1,"update":"u3k9","text":"The SEO report is ready.","audio":{…}} + <binary>
                                                            ← {"type":"done","turn":"t4"}
                                                            ← {"type":"update_cleared","ids":["u3k9"]}
```

**The panel.** It never reads a background *chat message* by itself (`web/speakrule.js`; an unclassified message
only within the window of what the tab last sent). A pill in the chat bar counts the pending updates (a toast shows a
new one); ▶ plays them in order and ✕ dismisses them. HTTP (cookie): `GET /api/voice/updates` → `{updates,
reply_window}`; `POST /api/voice/updates/ack {ids | all, played?}` (`played` counts as activity). The SSE stream sends
`{type: "updates", count, cleared?}` when the list changes; `/api/state` has `updates` and `config.replyWindow`.

**Auto-play in a focused panel.** While a panel is visible, in focus (`document.hasFocus()`; in the launchpad the
selected agent's iframe holds the focus) and online, it reads updates aloud by itself: a new one right away, and the
pending ones, oldest first, when the window comes back into focus. Each update gets a chime, then its `text` through
`/api/voice/tts`, and each is acked with `played: true` once it has played to the end (so it clears everywhere, the phone's
notifications too). It waits while the user records, has text in a text box, or a reply plays, until 1.5 s after;
talking (or anything else that stops the audio) ends the run and the rest stay pending. Hidden, unfocused or offline,
nothing plays and the pill counts them. Off with the panel's "Read updates aloud when this window is in focus" setting
(Voice settings menu, per browser, `localStorage['upa.updatesAloud']`) or the speaker button (spoken replies off).
Stale updates (older than 6 hours) are only listed, as in the Android app.

**Auto-play spoken updates (the UPA Desk).** A second setting in the same menu, "Auto-play spoken updates"
(`localStorage['upa.autoPlayUpdates']`), works the same way but doesn't need focus or visibility: updates play as they
arrive for as long as the panel is open and online. It defaults to on in the UPA Desk's shell (`window.UPADesk`) and off
anywhere else. It waits while a take is recorded or transcribed, a reply plays, Point & say is on, or a hands-free turn
from this panel is on its way (sent, or the assistant working on it inside the conversation window). A talk press stops
the run; when the turn is over, the unplayed updates continue (the interrupted one starts again, and the ones already
played aren't repeated). After `desk.pause` nothing plays by itself, even if the speaker button is turned back on.
`desk.resume` plays what's waiting. The desk's Electron shell allows autoplay. A browser that blocks audio until a
gesture gets one attempt, then a toast ("tap or press a key to hear the updates"), and the first tap or key plays them.
Before playing, the panel claims the ids: `POST /api/voice/updates/claim {ids, client}` → `{ids}`, the ones this client
may play (not held by another client; a claim lasts 30 s, renewed every 10 s while the panel reads, or until the update
is acked; it goes at once when the claiming tab's event stream closes, so a tab that died mid-read holds nobody up);
`{ids, client, release: true}` gives back the ones it didn't play. The panel sends `exclusive: true`: one device reads
updates at a time, so while another client (a panel, the phone's session) holds a live claim on any pending update the
answer is `{ids: [], busy: true}` and the panel tries again 5 s later (the desk doesn't read update B while the phone
still reads A). In the panel itself spoken lines never overlap: a line that comes while another plays waits for it
(web/voice.js `speak`), tabs of the panel in one browser take turns (a BroadcastChannel claim, renewed every 5 s while a
tab speaks and lapsing 15 s after, so a crashed tab doesn't keep the others quiet), and auto-play's chime waits for the
line before it.

**In the OS view.** Kriya's window has the same pill, Play again on messages, and the same two settings (same `localStorage`
keys). The list, the claims and the reading are one module for both views (`web/voiceupdates.js`; the pill:
`web/voiceupdatespill.js`; Play again: `web/voicereplay.js`); `web/universe/kriya/updates.js` says when it may speak there. Its
Play claims too and reads one after the other, so Stop leaves the rest pending. While something keeps it waiting no timer runs
(`events: true`): the talking, the message box, and apps' frames (`desk.on('touched')`, `desk.typing()`) tell when it is over.

**Who plays an update.** Exactly one device. Panels and voice sessions share one claim per update on the server
(`server/updates.ts`). A panel claims before it auto-plays, as above. A session's `play_update` (the user's Play, or the
app's foreground auto-play) claims for its own client (`voice:<session>`). It plays only the ids it got (`playing.ids`)
and lists the rest in `playing.skipped`: ids a panel or another session is playing, and asked-for ids already played or
acked. With nothing left to play it sends `error` `nothing` with `skipped`, and stops nothing it was already saying.
A session holds its claim while it speaks: a panel's claim skips those ids. When it finishes, the ids are cleared (gone
everywhere). On a barge-in, `cancel`, another play or a disconnect, the session gives the claim back and the unplayed ids
stay pending. An app without auto-play needs no change.

```
(a focused panel is reading u3k9; the app comes to the foreground and auto-plays)
→ {"type":"play_update"}                                    ← {"type":"hush","reason":"play"}
                                                            ← {"type":"playing","turn":"t5","ids":["u4m2"],"skipped":["u3k9"]}
                                                            ← … reply_part with "update":"u4m2" …, done, update_cleared ["u4m2"]
(later the panel finishes and acks u3k9)                    ← {"type":"update_cleared","ids":["u3k9"]}
```

## Only the agent in focus speaks

A reply for a phone or panel that has since switched to another agent is held, not spoken, and plays when a device
switches back (item 78): `reply` with `held`, `unheard`, `elsewhere`, and `config` `speak_others` / `cue` / `chime`.
See [voice-focus.md](voice-focus.md).

## Phone actions (item 81)

The app says which phone actions it runs (`config.actions`), and the agent's `phone_action` verb sends it
`{type: "action"}`; the app answers with `action_result`. A short spoken "yes" / "no" / "the second one" to a confirm
sheet or choice list on the phone is decided in the session (`action_decision`) and never reaches the agent. See
[PHONE-ACTIONS.md](PHONE-ACTIONS.md).

## Agent switching

- **One take, one agent** <a id="one-take-one-agent"></a> (item 54). A take may carry an id (`take` on `start` /
  `text`; the panel sends it with `POST /api/chat {text, voice, take}`). The agent accepts an id once
  (`server/takes.ts`) and, under the launchpad, claims it there first (`POST /agent-api/takes/claim {take}`,
  `launchpad/server/voiceroute.ts`): a second agent gets `409 {agent}` and drops the take (`duplicate_take` here, `409`
  on /api/chat). No id: accepted as before. The panel uses the clicker bridge's press id when a press started the
  take, so panels that heard the same press share it. Inside the launchpad only the panel on screen (`self.shown` in
  the hello) opens the mic or acts on talk keys and the bridge; a panel hidden mid-take drops it and lets go of the mic.
- **Switching agents** in the launchpad (`POST /api/active`): the other running agents get
  `POST /api/inbound/switched {agent: {id, name, url}, devices: [id…]}` (bearer `UPA_INBOUND_TOKEN`), and each voice
  session there of one of those devices (the user's own phones; for an admin also the ones with no owner) gets
  `handoff {agent, spoken: false, switched: true}`.
- **Handoff** (the master calls `handoff_to_agent`): the launchpad delivers it to the target and sets it active. Every
  voice session on the old agent is told `handoff {agent: {id, name, url}, spoken}`: the one whose turn it was after
  the "Handing you over" reply (with that `turn`), the others (the handoff was asked for in the panel or on another
  device) at once, without a `turn`. A handoff with `switch: false` (the other agent works on it in the background) is
  not sent. The app disconnects and connects to the target with the same device token (the launchpad gives it to every
  agent). The address: from the launchpad's `GET /api/device/agents` (the agent's own `url` may be null when it has no
  HTTPS address); `url` for a standalone server. It keeps the target as its agent (a chosen agent becomes the target),
  plays a short switch tone and shows "connected to *target*". It sends `follow` (which speaks the target's answer,
  even when that turn already ran) after its own turn or when the handoff was `spoken`. A handoff during a take waits
  until that take is answered.
- **Switched in the launchpad** (the user picked another agent): the app asks `GET /api/device/agents` on the
  launchpad (same token) for `active` when it connects and after each turn, and moves when it changed (the app's
  "Follow the launchpad's active agent" setting).

## Testing

- `node --test test/voicesession.test.ts`: the session against the real server with the stub master
  (`UPA_NO_AGENTS=1 UPA_STUB_MASTER=1`) and fake Granite/Magpie servers: auth, a full turn, Opus replies, typed text,
  repeat, approvals with a voice comment and a plain answer, barge-in, cancel, follow, handoff, bad input, and
  background updates (an unasked turn within the window is spoken; after it an update, queued while offline, delivered
  on reconnect, cleared by an ack; `play_update`; the claim route; `play_update` skipping a panel's claim, a panel
  claim refused while the session plays, released on barge-in).
- `node --test test/updates.test.ts`: the classification on a fake clock, what an update says, the panel's rule, claims.
- `node --test test/updates-autoplay-browser.test.ts`: auto-play in Chromium with faked focus and visibility (plays and
  acks when focused, waits when hidden, in order on regaining focus, one of two focused panels, deferred while typing,
  barge-in, the setting off, review mode).
- Against real speech: start a preview server with `UPA_NO_AGENTS=1 UPA_STUB_MASTER=1 UPA_ASR_URL=… UPA_TTS_URL=…`
  (or a real master), make a token with `UPA_HOME=… node scripts/device-token.ts add test`, then

  ```sh
  node scripts/voice-session-client.mjs --url http://127.0.0.1:7871 --token upad_… --audio question.wav --out /tmp/replies
  node scripts/voice-session-client.mjs … --audio publish.ogg --answer changes --comment-audio comment.wav
  node scripts/voice-session-client.mjs … --audio q.wav --summary --barge-in other.wav
  node scripts/voice-session-client.mjs … --audio q.wav --cancel-after 300
  ```

  The stub master answers "SAY: You said: …", asks for an approval when it hears "publish" or "approve", and hands
  over on "switch to <agent>".

## Deploying

The server code is in the agent image: **rebuild the image** (launchpad ⚙ → Agent image → Rebuild) and restart the
agents. The launchpad's Devices page and device API need a **launchpad restart**. Agents read
`/run/upa/devices.json` from their existing `/run/upa` mount; no compose change is needed.

## The Android app (UPA Voice)

A separate repo (`upa-android`). It is a hybrid: the main screen is the launchpad in a WebView, and a native
foreground service speaks this protocol when the app is minimised or the screen is off. An accessibility key filter
recognises the learned presenter by its input device (descriptor, vendor/product id, name) and consumes every event
from it, so it never types into other apps. While the app is in front and focused, those keys are replayed into the
page as `keydown`/`keyup` on `window`, where the launchpad forwards presenter keys to the agent panel (`upa:key`), so
the panel's own clicker mapping (`web/clicker-map.js`) and web voice handle them; in the background the native
service handles them with the app's mapping. Pages see `window.UPAAndroid` (`isApp()`, `version()`, `status()`,
`openSettings()`, `keepScreenOn(on)`) and `upa-android-status` events; the launchpad marks `<html class="upa-android">`.
