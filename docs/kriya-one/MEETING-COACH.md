# Meeting Coach (MC1): the Kriya One side

A Mac menu-bar app listens to a therapy session, transcribes and de-identifies it, and every 1, 2 or 5 minutes sends
the new lines to Kriya One. A long-running coach worker here answers with 0–3 short nudges: **what to ask** and
**which technique to apply**, grounded in a **context pack** (the techniques the therapist is practising and documents).
Code: `server/coach.ts` (pairing, tokens, the WebSocket, sessions), `server/coachworker.ts` (the brief, the JSON
validation, the engine), `server/coachpacks.ts` (context packs), `web/one/cards/coach.js` (Settings → Meeting Coach).

## Pairing

Settings → Meeting Coach → **Pair a Mac** shows a 6-digit code (single use, 10 minutes; a new one replaces it) and
the address this page is open at. The Mac:

```
POST <panel>/api/coach/pair   {"code":"123456","device":"Mangala's MacBook"}
→ 200 {"deviceId":"m…","token":"upac_…","name":"Kriya One · Therapist"}
  400 wrong code · 410 expired or used · 429 more than 5 tries in 10 minutes from one address
```

The token is a **coach device token** (`upac_`): only its SHA-256 is kept (`.one/coach.json`). It opens
`/api/coach/ws` and nothing else: it is not a phone's `upad_` token, a session token or the panel cookie, and the red
team test (`test/coach-redteam.test.ts`) sends it four ways to every route the server names. **Revoke** in the list
stops it at once, closes its WebSocket (code 4401) and stops its session.

## The WebSocket: `wss://<panel>/api/coach/ws`

`Authorization: Bearer <token>`, or a first message `{"type":"auth","token":"…"}` (answered `{"type":"auth.ok",
"deviceId"}`; nothing else first, or no auth within 10 s: closed 4401). A wrong header token: the upgrade is refused (401).
It works through the panel's own address, `tailscale serve` and the local HTTPS proxy (they pass upgrades through).

Protocol v1 (Mac → Kriya): `session.start`, `transcript.push`, `session.stop`, `ping`. Kriya → Mac: `session.ready`,
`nudges`, `note.draft`, `status` (`thinking|idle|stopped`), `error`, `pong`.

**Additive to v1** (a Mac that doesn't know them can ignore them):

| Message | Direction | What |
|---|---|---|
| `{"type":"auth.ok","deviceId"}` | Kriya → Mac | the answer to a first-message `auth` |
| `{"type":"push.ack","sessionId","seq"}` | Kriya → Mac | every push, when it arrives. `"duplicate": true`: that (sessionId, seq) came before; it is ignored (no second turn) |
| `{"type":"session.pause","sessionId"}` | Mac → Kriya | no worker turns at all while paused; lines pushed meanwhile are kept and go with the first push after resume. The auto-stop doesn't run while paused (a pause ends the session after 3 h) |
| `{"type":"session.resume","sessionId"}` | Mac → Kriya | the auto-stop counts again from now; no turn until the next push with lines |
| `status` state `paused` | Kriya → Mac | the answer to a pause, and to a push while paused |

Rules:

- **An empty push never costs a worker turn** (founder, 8 Dec): no lines, or lines that are only whitespace, are
  acknowledged (`push.ack`, then `nudges` with `items: []`) and dropped. A `ping` never reaches the worker.
- **(sessionId, seq) once**: a repeated seq gets `push.ack … duplicate: true` and nothing else.
- **session.start with a sessionId Kriya knows** (still running) resumes the same worker: `session.ready` again with
  the same `workerId`; the Mac re-announces after every reconnect. An ended session can't be started again.
- **One live session per device**: a second session while the first one's Mac is still connected is refused
  (`error`); one whose Mac went away is stopped (its note draft saved) and replaced.
- **Auto-stop** 15 minutes after the last push with lines: a note draft, `note.draft`, `status stopped`.
- `model`: `sonnet|opus|haiku|fable` or a `claude-…` id when Claude is signed in on the instance; otherwise (or for one
  of the instance's local models by name) the local model of Settings → Models & services. `effort`: `low|medium|high`.

## The worker

One Claude Code session per meeting (`w-<workerId>` in tmux), started at `session.start` with the coach brief as its
first turn: a calm, brief clinical-supervision style coach; the pack's techniques and documents (40 000 characters of
text in the brief, the whole documents in its folder); never invent facts about the client; keep `[Client]` /
`[Person A]` tags as they are; reply ONLY with `{"items":[…]}`, 0–3 items, ≤ 25 words each. Each push sends only the
new lines to that same session (it keeps the history). A reply that isn't that JSON is retried once, then sent as one
plain `reflect` item. Its tools: Read, Glob and Grep (no shell, web, writing or upa verbs). It shows in the Workers list
as **Meeting Coach · <title>**; Stop there ends the session.

## What is kept

Only the de-identified transcript, the nudges and the note draft (`.one/coach/sessions/<id>.json`, 0600), deleted
after the retention (Settings → Meeting Coach, default 30 days) with the worker's own Claude Code transcript. Never audio.
