# Meeting Coach (MC1, MC2, NAT-MEETPACK1): the Kriya One side

The Meeting Coach's window inside Kriya (0.5.7, below), or the older Mac menu-bar app, listens to a meeting of any kind (a sales pitch, a client meeting, an interview, a negotiation, a
therapy session, a team meeting), transcribes and de-identifies it, and every 1, 2 or 5 minutes (or at once, when the
user presses **Suggest now**) sends the new lines to Kriya One. A long-running coach worker here answers with 0–3 short
nudges: **what to ask or say** and **which talking point or technique to use**, grounded in a **context pack**: one
Markdown document that says what this meeting is (made with the assistant in the chat, below).
Code: `server/coach.ts` (pairing, tokens, the WebSocket, sessions), `server/coachworker.ts` (the brief, the JSON
validation, the engine), `server/coachpacks.ts` (context packs), `server/coachverbs.ts` (the assistant's pack verbs),
`templates/skills/meeting-coach-pack/SKILL.md` (the assistant's flow), `web/one/cards/coach.js` (Settings → Meeting
Coach).

## The Meeting Coach inside Kriya (NAT-MEETPACK1, 0.5.7): no Mac app, no pairing

The coach ships with Kriya. Its window is a page of the panel, **`/coach`** (`web/coach/`): the desktop app's tray
menu has **Meeting Coach** (local and remote mode; it works while the main window is hidden or minimized,
`desktop/coachwin.mjs`: one narrow window at the right edge, kept on top, a pin to unpin it), Settings → Meeting
Coach has **Open the Meeting Coach** (in a browser: a pop-up of `/coach`). Nothing to set up: the page is signed in
already (the panel's cookie), knows its Kriya (its own origin), and uses Kriya's own services:

- **Speech-to-text**: the window records the microphone in 12-second pieces (whole files; a piece whose loudest moment
  is under the room floor is not sent) and posts each to `POST /api/voice/transcribe`, i.e. Kriya's default ASR
  (Settings → Voice: the built-in voice or a speech server). **Mic + call sound** (an online call) also takes the
  computer's sound (`getDisplayMedia` audio; in the desktop app loopback audio, for the coach window only): then the
  microphone is "Me" and the computer's sound "Them"; with the microphone only, every line is "Them" (it hears the room).
- **Voice**: optionally the top nudge is read aloud with `POST /api/voice/tts` (headphones).
- **Names to hide**: names the user lists are sent as `[Person A]`, `[Person B]`… and shown as names on this screen
  only (the transcript, the cards, the nudges, the note).
- The only per-meeting choice is the **context pack** (made in the chat, below) and, optionally, a title and the push
  interval (1, 2 or 5 minutes; Suggest now any time).

**The WebSocket of the window** is `/api/coach/ws?panel=<the panel token>` with the panel's cookie (http.ts checks
both, as for the voice session): with no coach token it is the built-in device **"This computer"** (`deviceId`
`"mlocal"`): answered at once `{"type":"auth.ok","deviceId":"mlocal","local":true}` (no `auth` message needed), never
stored, never listed under Paired Macs, never revocable. A request with a coach token is always that paired Mac (a
wrong one is refused 401 even from the panel). Without the panel's cookie and token: the Mac rules below. Everything
else (one live session per device, the protocol, the auto-stop, the note) is the same as for a Mac.

**The coach asks the master** (`ask_master`): when it needs a fact its pack doesn't give (a price, a date, what was
agreed), the coach worker may add `"ask_master": "<question>"` next to `"items"` in its JSON (≤ 500 characters; one
open at a time, at most 3 a session, `coach.ts ASKS_MAX`). Kriya sends it to the master as any worker's question
(`workers.ts askMaster`: "worker "Meeting Coach · …" asks …, answer with message_worker"). Additive messages:

| Message | Direction | What |
|---|---|---|
| `{"type":"master.asked","sessionId","question"}` | Kriya → window | the coach asked the master this |
| `{"type":"master.answer","sessionId","text"}` | Kriya → window | the master's answer (its `message_worker` to the coach's worker, taken by coach.ts within a second: a coach worker is never pumped) |
| `nudges` + `"master": true` | Kriya → window | the coach's turn on the answer (the answer goes first in the prompt of the next turn; alone, a turn of its own) |

The bundled skill **meeting-coach-pack** tells the master to answer such a question at once, briefly, from what it
knows, and never with secrets. The older **Mac app** keeps working (Settings → Meeting Coach → Older Mac app → Pair a
Mac); it is no longer needed.

## The window's cards (MEET-CARDS1, 0.5.9)

During a meeting the window shows **three or four cards** (icon, title, up to four short lines), filled by the coach.
Code: `web/coach/` (`coach.js` the session and the page, `cards.js` the cards and the details page, `editor.js` the card
editor, `filepick.js` the file picker, `engine.js` the model for meetings, also in Settings, `cardslib.js` and
`coachlib.js` the logic without a DOM), `desktop/coachwin.mjs` (the desktop window's shapes).

- **Nothing moves.** A card's place and size come from the window, never from its text: lines that don't fit are counted
  ("+2 more") and are on the details page. New lines have a bar and the card says **New** until its next update.
- **A card's states**: waiting for the first update; nothing to show right now; a source problem (the reason, and under
  it what the card showed before); "Updated 3 min ago". After an edit in the meeting: "Your change shows at the next update".
- **Details**: a tap on a card. Back or Esc returns to the cards. An update that comes meanwhile waits behind **Show the
  update**. The Markdown of the details shows raw HTML as text, loads no pictures and has no clickable links.
- **Shape**: landscape (cards side by side) or portrait (stacked). In the desktop app the switch also resizes the
  window: a wide strip at the top of the screen, or the narrow window at the right edge. Each shape keeps the place the
  user gave it (`coach-window.json` in the shell's folder) and is brought back inside a smaller screen. The pin is not touched.
- **Edit cards**, before or during a meeting: 3 or 4 cards, order, title, icon, what it shows (with examples), where it
  may look (context pack, files, folders, ask Kriya), how often. Save under a name, use without saving, reset to default.
- **AI model for meetings**: Same as Kriya, or an engine, model and effort only for meetings. When the chosen one stops,
  the window says so and offers **Use Same as Kriya**; the transcript, the cards and the open details page stay.
- **Names to hide** can change during the meeting. A name keeps its tag for the whole session.

## Pairing (the older Mac app)

Settings → Meeting Coach → **Pair a Mac** shows a 6-digit code (single use, 10 minutes; a new one replaces it) and
the address this page is open at. The Mac:

```
POST <panel>/api/coach/pair   {"code":"123456","device":"Mangala's MacBook"}
→ 200 {"deviceId":"m…","token":"upac_…","name":"Kriya One · Professional"}
  400 wrong code · 410 expired or used · 429 more than 5 tries in 10 minutes from one address
```

The token is a **coach device token** (`upac_`): only its SHA-256 is kept (`.one/coach.json`). It opens
`/api/coach/ws` and `GET /api/coach/packs` and nothing else: it is not a phone's `upad_` token, a session token or the
panel cookie, and the red team test (`test/coach-redteam.test.ts`) sends it four ways to every other route the server
names. **Revoke** in the list stops it at once (both routes answer 401), closes its WebSocket (code 4401) and stops its
session.

## The context packs: `GET <panel>/api/coach/packs` (0.4.17-dev.3)

The Mac's list of the context packs, for its "Context pack" picker. `Authorization: Bearer <token>` (the same coach
device token as the WebSocket; as a header only, not `?token=` or a cookie; the panel's cookie is not needed and not
enough):

```
GET <panel>/api/coach/packs   Authorization: Bearer upac_…
→ 200 {"packs":[{"id":"pec2e4b03","name":"practice space test","techniques":5,"documents":1,"updatedAt":"2026-12-09T02:31:07.412Z"}]}
  401 no token, an unknown or revoked one · 405 not GET
```

Sorted by name (any case). Only each pack's id, name and how many techniques and documents it has: never the
techniques' text or the documents (names or contents). Settings → Meeting Coach → Context packs also shows each pack's
id, with a Copy button. Unchanged in MC2: `techniques` is now the number of bullets under the pack's "Talking points
and techniques" heading, `documents` the attached documents, `updatedAt` the last save.

## Context packs (MC2): made in the chat

A pack is **one Markdown document with a name**, plus optional attached documents (their text). The user tells the
assistant about the meeting ("I'm meeting client X, this is my company… make a context pack"); the assistant drafts the
pack on the canvas with the template below, they change it together, and only when the user says to freeze / save it
does the assistant call `coach_pack_save`. It then tells the user to press refresh in the Mac app, which lists the pack
(`GET /api/coach/packs`). The bundled skill **meeting-coach-pack** gives the assistant this flow.

The template (`coachpacks.ts` `TEMPLATE`; the skill has it word for word):

```markdown
# <Pack name, e.g. "Acme renewal pitch">

**Meeting type:** <sales pitch, client meeting, interview, negotiation, therapy session, team meeting, …>

## My role and company
<who I am in this meeting, my company or practice, what we offer>

## Who I'm meeting
<who they are, their role and organisation, what they care about; names as tags such as [Person A] are fine>

## Goals for this meeting
- <the outcome I want>

## Talking points and techniques
- <a point to make, a question to ask, or a technique to use (e.g. SPIN questions, anchoring, reflective listening)>

## Things to avoid
- <topics, phrasings or commitments to stay away from>

## Background
<anything else worth knowing; attached documents are listed here>
```

The coach's brief has the whole Markdown (its headings one level down) and up to 40 000 characters of the documents'
text (all of it in the worker's folder). The Markdown is 30 000 characters at most; 20 documents per pack, 50 packs.

**The assistant's verbs** (master only, Kriya One only; a worker, a tool server and the coach device token get none):

| Verb | Input | Answer |
|---|---|---|
| `coach_pack_list` | `{}` | `{"packs":[{"id","name","meetingType","version","documents","documentNames","createdAt","updatedAt"}]}` |
| `coach_pack_get` | `{"pack": "<id or name>"}` | `{"id","name","version","meetingType","createdAt","updatedAt","markdown","documents":[{"id","name","type","chars","addedAt"}],"versions"}` |
| `coach_pack_save` | `{"name", "markdown", "id"?, "docs"?: [{"name","text"}], "drop_docs"?: ["<name or id>"]}` | `{"ok":true,"id","name","version","created","updatedAt","documents","note"}` |
| `coach_pack_delete` | `{"pack": "<id or name>", "approval_id"?}` | first `{"ok":true,"approval_id","status":"pending"}`; after the decision `{"ok":true,"deleted","name"}` or `{"ok":false,"status":"changes"}` |

- **Save** needs no approval (the user's own data, saved on their word). Without `id`, a pack with the same name (any
  case, one only) gets a new version; otherwise a new pack is made. Each save is a new `version`; the earlier Markdown
  is kept in `versions/v<N>.md` (the last 20). A document in `docs` with the name of an attached one replaces it.
- **Delete** asks first: an approval card; the pack (with its versions and documents) goes the moment the user
  approves. An approval the agent asked for itself deletes nothing.
- **Settings → Meeting Coach → Context packs** is a read-only list: name, meeting type, updated and version, the id
  (Copy), **View** (the Markdown and the documents), **Delete**, and the hint "ask the assistant to make or change a
  pack". (The 0.4.17-dev.3 Settings routes that made and edited packs, `POST /api/one/coach/packs`, `PUT …/<id>` and
  `POST …/<id>/docs`, are still served for scripts, behind the panel's sign-in and token; the page no longer uses them.)
- **Migration**: a pack made with the 0.4.17-dev.3 Settings form (a name, techniques, documents) is rendered into the
  Markdown form once, when Kriya starts (`# <name>`, `## Talking points and techniques` with one bullet per technique,
  `## Background` naming the attached documents); its id, documents and `updatedAt` stay, its version is 1.

## The WebSocket: `wss://<panel>/api/coach/ws`

`Authorization: Bearer <token>`, or a first message `{"type":"auth","token":"…"}` (answered `{"type":"auth.ok",
"deviceId"}`; nothing else first, or no auth within 10 s: closed 4401). A wrong header token: the upgrade is refused (401).
It works through the panel's own address, `tailscale serve` and the local HTTPS proxy (they pass upgrades through).

Protocol v1 (Mac → Kriya): `session.start`, `transcript.push`, `session.stop`, `ping`. Kriya → Mac: `session.ready`,
`nudges`, `note.draft`, `status` (`thinking|idle|paused|stopped`), `error`, `pong`.

**Additive to v1** (a Mac that doesn't know them can ignore them):

| Message | Direction | What |
|---|---|---|
| `{"type":"auth.ok","deviceId"}` | Kriya → Mac | the answer to a first-message `auth` |
| `{"type":"push.ack","sessionId","seq"}` | Kriya → Mac | every push, when it arrives. `"duplicate": true`: that (sessionId, seq) came before; it is ignored (no second turn) |
| `{"type":"session.pause","sessionId"?}` | Mac → Kriya | no worker turns at all while paused; lines pushed meanwhile are kept and go with the first push after resume. The 15-minute auto-stop doesn't run while paused; a pause longer than **60 minutes** ends the session (`paused-too-long`, with a note draft). MC2: `sessionId` may be left out (the device's running session) |
| `{"type":"session.resume","sessionId"?}` | Mac → Kriya | the auto-stop counts again from now; no turn until the next push with lines (or a Suggest now) |
| `status` state `paused` | Kriya → Mac | the answer to a pause, and to a push or a `nudge.request` while paused |
| `transcript.push` + `"now": true` | Mac → Kriya | MC2 **Suggest now** with new lines: the worker is told the user wants advice at this moment. `push.ack` carries `"now": true`, the `nudges` answer too. With no lines it is a `nudge.request` |
| `{"type":"nudge.request","sessionId"?,"seq"}` | Mac → Kriya | MC2 **Suggest now** with no new lines: a turn at once on what the worker has (or, before anything was said, how to open the meeting), answered `push.ack {seq, now: true}` then `nudges {seq, items, now: true}`. Its seq is the request's own (a repeated one: `push.ack … duplicate: true`, no turn); use the next number, as for a push |

Rules:

- **Suggest now, one in flight** (MC2): a Suggest now that comes while the worker is thinking is not refused and not
  answered twice: it is folded into the next turn, which starts the moment the current one ends, together with any lines
  pushed meanwhile; that turn's `nudges` carries the seq of the last of them and `"now": true`. At most 12 Suggest-now
  turns a minute per session (`KRIYA_COACH_NOW_PER_MIN`); past it, `{"type":"error","sessionId","seq","code":
  "rate-limited","message"}` (a `now` push's lines still go in as an ordinary push). While paused: no turn, `status paused`.
- **Pausing on the Mac**: the app pauses listening itself (nothing is sent while paused). Sending `session.pause` /
  `session.resume` as well keeps Kriya from ending the session after 15 minutes without pushes; without them, the
  auto-stop ends it as usual.

- **An empty push never costs a worker turn** (founder, 8 Dec): no lines, or lines that are only whitespace, are
  acknowledged (`push.ack`, then `nudges` with `items: []`) and dropped. A `ping` never reaches the worker.
- **(sessionId, seq) once**: a repeated seq gets `push.ack … duplicate: true` and nothing else.
- **session.start with a sessionId Kriya knows** (still running) resumes the same worker: `session.ready` again with
  the same `workerId`; the Mac re-announces after every reconnect. An ended session can't be started again.
- **One live session per device**: a second session while the first one's Mac is still connected is refused
  (`error`); one whose Mac went away is stopped (its note draft saved) and replaced.
- **`packId`** in `session.start` (optional; `null` or `""` for none): the pack's id (`p` + 8 hex, from
  `GET /api/coach/packs`). Since 0.4.17-dev.3 it may also be the pack's **name**, trimmed and in any case, when exactly
  one pack has that name (the session records the id). Otherwise `error`: `no such context pack "…". The context packs
  here: "…", "…"`, or `2 context packs are named "…": use the id of the one you mean (…)`.
- **Auto-stop** 15 minutes after the last push with lines: a note draft, `note.draft`, `status stopped`.
- `model`: `sonnet|opus|haiku|fable` or a `claude-…` id when Claude is signed in on the instance; otherwise (or for one
  of the instance's local models by name) the local model of Settings → Models & services. `effort`: `low|medium|high`.

## The worker

One Claude Code session per meeting (`w-<workerId>` in tmux), started at `session.start` with the coach brief as its
first turn: a calm, brief coach for any kind of meeting (MC2: nothing in the brief assumes therapy; the context pack
says what the meeting is, its purpose, the user's role, who they meet and their goals; without a pack it works it out
from the transcript); the pack's Markdown and documents (40 000 characters of document text in the brief, the whole
documents in its folder); "Me" is the user, "Them" everyone else; never invent facts about anyone; keep `[Person A]` /
`[Client]` tags as they are; a Suggest now means the user wants advice at that moment; reply ONLY with `{"items":[…]}`,
0–3 items, ≤ 25 words each (kinds `ask`, `technique`, `reflect`, `caution`, unchanged). The note draft at the end: what
the meeting was about, what the other side brought, what was agreed, the pack's goals met or open, next steps. Each push sends only the
new lines to that same session (it keeps the history). A reply that isn't that JSON is retried once, then sent as one
plain `reflect` item. Its tools: Read, Glob and Grep (no shell, web, writing or upa verbs). It shows in the Workers list
as **Meeting Coach · <title>**; Stop there ends the session.

## What is kept

Only the de-identified transcript, the nudges and the note draft (`.one/coach/sessions/<id>.json`, 0600), deleted
after the retention (Settings → Meeting Coach, default 30 days) with the worker's own Claude Code transcript. Never audio.
