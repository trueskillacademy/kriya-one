# Secure dictation

Say a password or a one-time code letter by letter. It is typed into the field that has the focus in the
assistant's browser (or on a linked phone). The assistant never gets the value. It only gets
"typed 11 characters". This is item 74.

It is for hands-free use: typing a password from the sofa with a clicker, or when typing hurts.

## Starting it

Only the **owner's own panel** can start it. Requests need the panel token (`server/panelauth.ts`) and the role
owner (or the single-password login). A canvas page, a tool app or a colleague the assistant is shared with gets a
403.

You can start it in four ways:

- **The live view.** A big **Dictate password** or **Dictate code** button shows over the live view when the page
  has a password field or a code field focused. The panel asks `GET /api/dictate/status` every 2.5 s, but only
  while a browser live view is on screen.
- **The browser hand-off banner.** It has a **Dictate secret** button. The `browser_handoff` tool description tells
  the assistant to click into the field first.
- **A clicker button.** Map the action "Dictate a password or code (secure dictation)" in Settings → Clicker.
- **Saying "secure dictation".** Say it to the assistant (Talk). The phrase opens the dialog and is not sent to the
  chat.

## How it works

```
panel (owner, panel token)                    agent server (server/dictate.ts)                  local services
 ├ POST /api/dictate/start {session}  ───────▶ focused field? never-dictate site? rate limit
 ├ POST /api/dictate/<id>/take (WAV)  ───────▶ ASR (Settings → Services, kind asr) ───────────▶ /v1/transcribe
 │                                             dictategrammar.ts: deterministic parse
 │                                             only the words it couldn't place, each run alone ─▶ LLM /v1/messages
 │  ◀── masked preview "11 characters: 2 capitals, 3 digits, 1 symbol"           (temperature 0, no tools, no history)
 ├ POST /api/dictate/<id>/reveal (while "Hold to reveal" is held)
 ├ POST /api/dictate/<id>/readback ──────────▶ TTS → connected phones only (device voice sessions), never the panel/TV
 └ POST /api/dictate/<id>/enter {save?, phone?} → CDP: JS_FOCUSED, Input.insertText, JS_AFTER (vault.ts, as vault_fill)
                                                  or the phone bridge's set_text
                                                → value zeroed; audit line; "[secure dictation · <session>] typed N
                                                  characters" to whoever drives that browser session
```

### Speech

- The takes are recorded by the panel itself (`web/dictate.js`). It has its own recorder: no live previews and not
  the voice route (`/api/voice/*`).
- Each take is sent to the first ASR service, or to the one picked with `?asr=<id>` (for example IndicConformer on
  the GPU box). It is sent with `punctuation=false`, and without the vocabulary or the keywords.
- The audio buffer is zeroed after recognition. A failed take is never kept on disk, unlike `voice.ts`, which keeps
  long takes.
- Error messages from the recogniser are cut to their HTTP status, because the body could quote what was said.

### The grammar (`server/dictategrammar.ts`)

| Said | Typed |
| --- | --- |
| "a", "bee", "alpha", "x-ray", "A for apple", "d as in delhi" | the letter, lower case |
| "capital A", "cap", "upper", "big"; "small b"; "caps on" … "caps off" | upper or lower case |
| "five", "digit five", "number five", "5", "1987" | digits |
| "twenty three", "five hundred", "two thousand twenty six" | 23, 500, 2026 |
| "double seven", "triple zero", "quadruple one" | 77, 000, 1111 |
| "oh" next to a digit | 0 (otherwise the letter o) |
| ek do teen char paanch chhe saat aath nau shunya das; एक दो तीन…; १२३ | Hindi digits |
| ondu eradu mooru naalku aidu aaru elu entu ombattu sonne hattu; ಒಂದು…; ೧೨೩ | Kannada digits |
| "at the rate", "at sign", "underscore", "hash", "dot", "dash", "plus", "star", "open bracket", "space" … | symbols |
| "backspace", "scratch that", "delete" | removes the last character |
| "the", "letter", "then", "and", "um" | ignored |

- A take that is only **"enter"**, **"again"**, **"cancel"** or **"read it back"** is a command, not part of the
  value.
- Words the grammar can't place (such as "to" or "won") go to the local LLM, one run of words at a time. The LLM
  never sees the characters the grammar already placed.
- If no LLM is set up, or it can't tell, the dialog says how many words it didn't understand. Nothing is guessed.

### Confirming without looking

- **The masked preview.** It shows only the length and the kinds of characters, for example
  "11 characters: 2 capitals, 4 small letters, 3 digits, 2 symbols".
- **Hold to reveal.** The value is fetched while the button is held and cleared from the page when you let go.
- **Read back on my phone.** It is offered only when a phone's voice session (Kriya app, device token) is
  connected. The value is spelled out ("capital A, small b, digit 3") as audio only, with no text and no TTS cache.
  It is never played on the panel or the TV.
- **The clicker** (while the dialog is open): talk speaks or stops, answer enters, ▲ says it again, cancel cancels.

### Entering it

- The value is typed exactly as `browser_fill_secret` types it: through CDP into the focused field (selected, so it
  is replaced). The field is then marked and masked on screen.
- The site is checked again against the never-dictate list at Enter, in case the page moved on in the meantime.
- **The phone target.** Pick "Type into: phone …". The value goes to `POST /agent-api/phones/<id>/call {op:
  set_text, args: {text, mode: replace}}`. The launchpad logs only the op name.
- **Save to the vault for this site** (passwords only, never codes) sends `POST /agent-api/vault/dictated`. The
  launchpad then keeps a personal entry of the agent's owner, named after the site and for that site only. Next
  time the dialog shows **Type saved "<entry>" password**, which types it with one click and no speaking.
- For codes, the dialog suggests one-time codes (`browser_fill_otp`) where the user allowed them.

## Safety

- **The never-dictate list.** Launchpad settings → Secure dictation ("Never dictate on these sites"), stored as
  `dictateNeverSites` in `/api/org-settings`. Each site covers its subdomains. Standalone installs use
  `UPA_DICTATE_NEVER_SITES`. Listed sites are refused at start and again at Enter.
- **Rate limits** per 10 minutes: 12 starts, 40 takes, 10 enters, 30 reveals, 10 read-backs, 10 one-click fills.
- **One dictation at a time.** It is wiped after 3 minutes idle (`UPA_DICTATE_IDLE_MS`), on cancel and on Enter.
- **Audit.** One line per outcome, never the value. It goes to the launchpad's vault audit (entry
  "(secure dictation)") and to `state/dictate-audit.jsonl`.
- **Never** in a log line, a bus event, the chat, the inbox, a file, an error message or a URL. The route answers its
  own errors before the server's generic handler, which logs 500s.
- **Limits.** JavaScript strings can't be zeroed. The transcript and the value exist as strings briefly, while
  parsing and for the CDP call. The value is kept in a Buffer, which is zeroed. Anyone in the room hears a spoken
  password, and the dialog says so.

## Tests

- `test/dictategrammar.test.ts`: the grammar, including Hindi and Kannada.
- `test/dictate-browser.test.ts`: real Chromium with fake ASR, LLM, TTS and launchpad. Covers typing, leaks (inbox,
  chat, files, logs, bus events), the never-dictate list, codes, one-click vault, the phone target and rate limits.
- `test/dictate-ui-browser.test.ts`: the panel with a fake microphone and the real web-browser tool, in light and
  dark.
- `launchpad/test/company.test.ts`: save-to-vault and the never-dictate setting.
- `launchpad/test/orgsettings.browser.mjs`: the setting's UI.
