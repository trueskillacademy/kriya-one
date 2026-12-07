# Web Browser (upa tool)

One persistent headless Chromium that the master drives step by step in plain words ("open X", "search Y",
"click the blue Sign in button"), live-streamed to a canvas app where the user watches and can take control.
Workers drive it too, each in its own **session** (its own tab, same logins); files it downloads are saved by name.
It grew out of an earlier Python web agent of the author's (vision mode and a screencast panel).

## MCP verbs (every result is one short text, ≤ 600 chars; `browser_read` ≤ max_chars + a header)

Every verb takes an optional **`session`** (a short slug, default `"main"`). See *Sessions* below.

| verb | does | returns |
|---|---|---|
| `browser_open({url, session?, private?, profile?})` | navigate the session's tab (a new session gets its own tab); bare domain → https, other text → DuckDuckGo search. `private: true`: a new session in its own browser context (see *Private sessions*) | `opened → <url> — "<title>"` (`opened (private) → …`) |
| `browser_act({instruction, grounding?, session?})` | plain-words GUI action(s), or by index from the element list (`click [12]`, `type 'x' into [7]`, `hover [3]`), grounded (see *Grounding*), done with CDP mouse/key events, then waits for the page to settle; `grounding: "dom" \| "locateanything"` for this call only | `clicked button "Actions for gpu-box" at (1213,143) [element list] → menu opened → <url> — "<title>"` |
| `browser_type({text, target?, mode?, grounding?, session?})` | type text given as a parameter (for long text: emails, forms); into `target` (plain words or `[n]`) appended after its content unless `mode: "replace"`; no target: the focused field at its cursor; newlines as line breaks/paragraphs; password/vault fields refused | `typed "Dear Sir,⏎⏎Regarding…" (240 chars) into textbox "Message Body" at (375,234) [dom] (appended after its 35 chars; it now holds 275) → <url>` |
| `browser_find({description, grounding?, session?})` | is it on screen? | `on screen: button "Sign in" at (x,y) box [x1,y1,x2,y2] [Holo + zoom]` |
| `browser_read({max_chars=1500, query?, elements?, session?})` | visible text of the viewport (or the rows anywhere on the page containing `query`); `elements: true`: the visible **interactive elements**, numbered (see *Element list*) | URL line + text / element rows |
| `browser_screenshot({full_page?, inline?, session?})` | PNG to `state/screenshots/` (last 50 kept); a worker's goes to its own folder's `.screenshots/` (the browser's folder, with the profile, stays private to workers) | the master: the path only; a worker: its path and the image inline (not for a full page unless `inline: true`) |
| `browser_back({session?})` | history back | URL + title |
| `browser_tabs({switch?, close?, new?, session?})` | list the sessions and other tabs (`[name]` = owner, `*` = yours); switch your session to / close a free tab, open a new tab for your session | ≤ 8 short rows |
| `browser_close({session})` | close a session: its tab and its canvas view (`main` can't be closed); a private one's context is discarded | `closed session "x"` / `closed private session "x" (nothing kept)` |
| `browser_downloads({session?})` | the session's downloads: in progress, then the last 5 | `name (size) → path` rows |
| `browser_show({session?})` | open or focus the session's live view on the canvas, titled "Browser · <session>" | item id, grounding (`Holo + zoom`, `LocateAnything (unreachable: DOM fallback)`, `DOM only`), page |
| `browser_grounding({use?, session?})` | the session's grounding and the choices; `use` switches it, but only to `dom` or `locateanything` (other models, e.g. Holo + zoom, are the user's choice: `not switched: you may only choose "dom" or "locateanything"; …`) | `grounding: Holo + zoom [vision+zoom]; choices: vision (Holo), vision+zoom (Holo + zoom), locateanything (LocateAnything), dom (DOM only)` |
| `browser_audio({on, volume?, session?})` | let the user hear the session's page in its live view ("turn on the browser speaker"): sound on for this session even when Settings has it off, and a big **Tap to hear** button in the live view where the device needs a tap (see *Engine* → **browser_audio**); `on: false` mutes and stops; `volume` 0–100 | `playing` / `sound on; waiting for a tap on Android phone` / `sound off` / `sound is turned off by your admin` |
| `browser_upload({target, path, session?})` | attach a file (or a list) to a file input: a visible one, a hidden one behind a button, or the file chooser a click opens | `attached cv.pdf (12 KB) to … (the page has: cv.pdf)` |
| `browser_print_pdf({name?, landscape?, session?})` | the page as a PDF (`Page.printToPDF`) into `/shared/Outputs` (else the session's downloads) | the path |
| `browser_unlock_pdf({path, entry, field, session?})` | an unlocked copy of a password-protected PDF, the password a vault field (the agent server does it) | the copy's path |
| `browser_extract_table({which?, all_pages?, max_pages?, out?, session?})` | a table (number, words from its title/headers, or the biggest) and, with `all_pages`, the pages after it (its Next button, ≤ `max_pages`, default 20) to `.xlsx` (default) or `.csv` | `saved 27 rows + a header from 3 pages → <path>` |
| `browser_permissions({site?, permission?, setting?, latitude?, longitude?})` | list or set per-site permission rules | the rules |
| `browser_list_secrets`, `browser_fill_secret`, `browser_check_secret` | the vault (docs/VAULT-SECURITY.md) | one line |
| `browser_show({session?})` | open or focus the session's live view on the canvas, titled "Browser · <session>" | item id, grounding mode, page |
| `browser_handoff({reason, remind_min?, timeout_min?, cancel?, session?})` | hand the browser to the user (CAPTCHA, code, "is this you?"): notified on phone and panels with a link to the live view in take-control mode; `[browser handoff done · <session>]` in the inbox when they hand back (docs/BROWSER-HANDOFF.md) | `handed over to the user (hand-off bh…)` |
| `browser_fill_otp({source: email\|sms\|totp, entry?, target?, wait_s?, session?})` | type a one-time code the agent server fetched (the user's email, a forwarded SMS, a vault authenticator) where the user allowed it; never shows the code (docs/OTP.md) | `filled the code from the email from <sender>` |
| `browser_network({action: start\|stop\|list\|get\|export, filter?, page?, id?, raw?, approval_id?, session?})` | record the session's network (CDP, in memory), list it 20 rows a page (filters host/type/method/text/status), one request's headers and bodies (~2 KB), export a HAR to `/shared/Outputs/network/`; cookies, authorization headers and tokens always redacted, a raw HAR only with an approval (docs/NETWORK-CAPTURE.md) | rows / one request / the HAR path, wrapped as untrusted |
| `flow_to_tool({name, description, session?\|har?, include?, exclude?, dry_run?, replace?})` | turn the recorded flow into a tool in `<UPA_HOME>/tools/<slug>` whose verbs run as fetch() in the user's logged-in browser (writes need an approval); runs its HAR replay test | the verbs, what was skipped, the test result |

Any verb whose action makes the browser download a file adds one line: `downloaded Report.csv (23 B) → <path>`
(or `downloading …` if it takes longer than 15 s: see `browser_downloads`).

## Dialogs, HTTP logins, expired sessions (`lib/browser.mjs` Tab, `lib/relogin.mjs`)

Every tab connection enables `Page` and `Network`. `Page.javascriptDialogOpening`: an **alert** is accepted at once
and the next result says `Site said: “…”`; a **confirm, prompt or beforeunload** stays open and every result says
`Site asks: “…” (OK/Cancel): browser_act "accept the dialog" or "dismiss the dialog"` (a prompt: `"type 'X' into the
prompt"`; a confirm whose text deletes, pays, orders, submits, transfers… adds "ask the user before accepting"). While
one is open the page's scripts are paused, so `Tab.cmd` fails at once instead of hanging (a click that opens one
returns as soon as it opens); `state/dialog[-<session>].json` holds it. The `browser_act` steps `accept|ok|confirm the
dialog`, `dismiss|cancel the dialog`, `answer the prompt with X` answer it (`Page.handleJavaScriptDialog`).

After `browser_open` and `browser_act`, the main document's last response is checked:
- **401 + `WWW-Authenticate: Basic|Digest`** (headless Chromium shows an error page): if a vault entry covers the host,
  the agent server's `vault_http_auth` answers the challenge over its own CDP connection (`Fetch.authRequired`; the
  values never reach this tool) and the page loads; else `This site asks for a username and password (HTTP login)`.
- **An expired session**: the task was on a page of the site (not a login page) and is now on the site's login page
  (`/login`, `signin`, `sso`, `session-expired`, … in the URL) or got a 401, and the instruction wasn't a log in/out.
  With a vault entry for the host: the login form's username field (a field label like Username / Email / ID) and
  password field are filled through `vault_fill` (as `browser_fill_secret`: site check, first-use approval, audit),
  the form submitted (a two-step login: username, Continue, then password), and the tab goes back to the page it was on
  (unless the site took it on to the page the click wanted). Without one: `Your session on <host> has expired … There
  is no vault entry` plus the site's playbooks.

## Files (`lib/files.mjs`)

Files may come from or go to: the shared folder (`UPA_SHARED_DIR`, `/shared`), the downloads, the agent home
(`UPA_HOME`) and `WEB_BROWSER_FILE_ROOTS` (colon-separated), real paths (symlinks resolved). Refused: the browser's own
state (its profile), folders like `.ssh`, `.aws`, `.claude`, `.kriya-host`, `.config`, and names like `.env`, `id_rsa`,
`*.pem`, `*.key`, `*token*`, `*password*`, `*credential*`. `browser_upload` sets the files with `DOM.setFileInputFiles`
on the input under the target (or its label's control, or the one file input of its container); a button that opens a
chooser itself is clicked with `Page.setInterceptFileChooserDialog` on and the chooser answered. Output names never
overwrite: `name (2).ext`.

## Tricky controls (`lib/controls.mjs`)

| `browser_act` | does | fallback |
|---|---|---|
| `menu A > B > C`, `click A > B`, `hover A and click B`, `hover A, hover B, click C` | hovers each item, moving the mouse in steps through the open item's edge into the submenu (dropdowns and flyouts), waits for the next item, clicks the last | click the item, then script `mouseenter`/`mouseover`, then the keyboard (focus + ArrowDown / ArrowRight / Enter) |
| `set the Date of birth to 15/08/1990`, `pick date 2026-03-05 in the Travel date` | a native date input is set (value + input/change); a text field is typed in its own format (its placeholder: `DD/MM/YYYY`, `MM-DD-YYYY`, `YYYY-MM-DD`, `DD-MMM-YYYY`) | a read-only picker: opened and walked (its month/year selects, else ‹ › to the month), the day clicked |
| `select 'India' from the Country dropdown`, `set Country to India` | native `<select>`; a custom one is opened, typed into when it takes typing (react-select), the option clicked | ArrowDown + Enter |
| `set the Volume slider to 70` | `input[type=range]`: value + input/change | `role=slider`: a click on the track, then arrow keys to the value |
| `drag Card A onto the Done column` | HTML5 drag and drop through `Input.setInterceptDrags` + `Input.dispatchDragEvent` | a mouse drag in steps |
| `scroll until 'Item 57' is visible (at most 30)`, `scroll down 5 times` | scrolls to the bottom (and inner scrollers), waits for the page to grow, looks again; a match clipped inside a scroll container is scrolled into view there | stops at the end of the page |

`set X to Y` picks by what X is: a slider, a date, a dropdown, else a text field.

## Tables (`lib/tables.mjs`)

HTML `<table>` and ARIA grids (`role=grid|table`, `row`, `cell|gridcell|columnheader`); the header is the `<thead>` /
all-`<th>` row. With `all_pages`, the visible, enabled "Next" control (text Next/›/»/>, or aria-label/rel next) nearest
the table is clicked and the table read again once its first rows change; it stops when there is no Next, the rows
don't change, or at `max_pages` (and says there are more). `.xlsx` is written without dependencies (deflate with
`node:zlib`, inline strings, numbers as numbers, the header bold); `.csv` is UTF-8 with a BOM, cells that start with
`= + - @` are quoted with a `'` (no formulas).

## Permissions (`lib/permissions.mjs`)

`Browser.setPermission` denied for notifications, geolocation, camera, microphone and clipboard on every origin, then
the rules in `state/permissions.json` (per agent) for `http(s)://<site>`. A geolocation allow can carry coordinates
(`Emulation.setGeolocationOverride` on the tab while it is on that site). Pages never see a prompt.
The guard (`lib/guard.mjs`) sets these overrides, and nothing else does: Chromium resets every permission override of a
browser context when any connection that set one closes, so an MCP server that set them took the guard's
`speaker-selection` grant (the audio routing) with it when it exited. Before every verb an MCP server only waits for
the guard to have applied the current rules (`state/permissions-applied.json`). Limit: if another CDP client still
resets the overrides (a test, a debugger that set a permission), an AudioContext that was already playing into its
session's sink is suspended by Chromium and cannot be moved or resumed there again (setSinkId answers NotFoundError for
that context, a new one works); its page needs a reload. Media elements and new pages recover with the guard's re-grant.

## Sessions

A session is one tab (CDP target) of the **same** Chromium with the **same** profile, so logins are shared; each
has its own live view and canvas item. `main` is the master's (the tab the tool always drove; `state/active.json`
still points at it). Workers get this tool too: **a worker must always pass its own session name (e.g. its worker
name), never `main`**, and `browser_close` it when done.

- `browser_open({url, session})` creates the session (a new tab in its own headless window, so it renders and
  streams on its own) if it is new; the other verbs on an unknown session say so.
- Actions in a session only touch its tab. A click that opens a new tab moves *that session* to it (tabs opened by
  its tab: `Target.getTargets` openerId).
- `state/sessions/<name>.json` = `{id, item}` (tab and canvas item), one file per session (the master's and the
  workers' MCP servers are separate processes). Markers and take-control are per session too:
  `state/event[-<name>].json`, `state/control[-<name>].json`.
- Concurrency: each MCP server runs one verb at a time *per session* and sessions in parallel; grounding calls go
  to the vision service concurrently (LocateAnything serves 4 streams).

## Private sessions

`browser_open({url, session, private: true})` opens a **new** session (not `main`) in its own browser context of the
same Chromium (`Target.createBrowserContext`): its own cookies, storage and cache, signed in to nothing, seeing
neither the profile's logins nor another session's. Parallel jobs can so be signed in as different users at once.
`browser_close` disposes the context: nothing is kept. `profile: "<name>"` keeps its cookies in
`state/profiles/<name>.json` (0600; written after each verb and at close) and puts them back in the next private session
opened with that profile. A context lives as long as the browser: after a restart the session must be opened again.
A private session's downloads go to `<DOWNLOAD_DIR>/<session>/` like any other; its live view is labelled "private".
`lib/private.mjs`; `state/sessions/<name>.json` has `{private: true, context, profile}`.

## Engine: identity, GPU, display, audio

`lib/engine.mjs` decides how Chromium is launched; `state/engine.json` records how the running one was
(`{display, gpu, reason, renderer, identity}`). docs/GPU.md has the whole picture.

- **Identity:** the user agent, `navigator.platform`, `navigator.userAgentData` and the `Sec-CH-UA*` headers name this
  machine's architecture (`Linux aarch64`/`arm` on ARM, `Linux x86_64`/`x86` on amd64) with the brands "Google Chrome",
  "Chromium" and the GREASE brand of the version. `lib/guard.mjs` (one process per running browser, `state/guard.pid`)
  auto-attaches to every page, frame and worker and sets the override before it runs; every other client of a page
  (`CDP.connect` to a page) sets it too. No `--enable-automation`; `navigator.webdriver` is false.
- **GPU:** with `KRIYA_GPU=1` (the launchpad gives the agent the GPU), the device and `libEGL.so.1`, Chromium uses
  ANGLE on Vulkan (`--use-angle=vulkan --enable-features=Vulkan`, `--force-gpu-mem-available-mb=$KRIYA_GPU_MEM_MB`).
  The WebGL renderer is read back; a software one (or none) relaunches in software, with the reason recorded.
  `WEB_BROWSER_GPU=on|off` overrides.
- **Display:** `headless` (default) or `virtual`: a normal Chromium on Xvfb (`lib/display.mjs`, `state/display.json`).
  From the agent's Settings (`KRIYA_BROWSER_DISPLAY`), Launchpad settings → browser & gpu, or `WEB_BROWSER_DISPLAY`.
  Sites listed there switch a headless browser to the virtual display at `browser_open` (the sessions keep their
  pages; refused while private sessions are open, since their contexts would be lost).
- **Audio** (`lib/audio.mjs`): PulseAudio runs for the tool (`state/run`), with a null sink per session (`main`'s is
  the default). With "Stream audio to the live view" on, the guard routes each session's pages to its sink
  (`setSinkId`, after granting `speaker-selection`, again every 3 s). `GET api/audio?session=` is a binary stream (`app/audio-wire.js`:
  length-prefixed messages, Opus packets in numbered 40 ms batches; `lib/audiostream.mjs`). ffmpeg reads the sink's
  monitor only while someone listens; a viewer more than ~2.5 s behind skips batches rather than piling up delay.
  The live view (`app/audio.js`) reads it with `fetch`, decodes with WebCodecs and plays from an AudioWorklet jitter
  buffer (`app/audio-worklet.js`): 200 ms to start, +80 ms per underrun up to 500 ms, back down 20 ms every 10 s after
  30 s without one; an underrun fades out and back in (≤ 8 ms ramps) instead of clicking, and a backlog above
  target + 120 ms for 2 s is skipped between fades. While a session's sound plays its screencast is eased (every 2nd
  frame, JPEG quality 60, frames dropped once 1 MB is queued for a viewer). `window.__audioStats()` (and
  `?audiodebug=1`, an overlay) give the buffer, target, underruns, gap ms, late and lost batches and the jitter seen.
  `test/audio-jitter-test.mjs` plays a tone through a proxy adding 0–150 ms jitter and a 300 ms stall.
- **browser_audio** (`lib/sound.mjs`, `app/taptohear.js`, item 55): the agent's request for a session is
  `state/sound[-<session>].json` (`{on, volume, at}`). While it is on, that session streams sound as if the setting were
  on (the install's setting itself is not changed; `browser_close` and `on: false` drop the request), and the guard
  routes the pages' audio. The canvas backend sends the request to the session's live views in their state events
  (`{sound}`). A browser starts an AudioContext only after a gesture on that device, so a live view plays at once only
  where it may (the user already tapped that view, or a WebView that allows it: the Kriya Android app with
  `setMediaPlaybackRequiresUserGesture(false)`, docs/ANDROID-FOLLOWUPS.md); otherwise it shows a big **Tap to hear**
  button over the view, and one tap starts the sound and removes it (*Not now* dismisses it; the speaker still
  works). Each live view reports back (`POST api/sound`: playing, or waiting for a tap) and the backend keeps the list
  in `state/soundview[-<session>].json` with each view's device (from its user agent: Android phone, iPhone, Mac…);
  the verb waits up to 3 s for every open view to answer and says `playing`, `sound on; waiting for a tap on
  <devices>` or, with no view open, to use `browser_show`. Launchpad settings → browser & gpu → **Agents may turn on
  browser sound** (on by default; `agentAudio` in `state/settings.json`, `KRIYA_BROWSER_AGENT_AUDIO=0` outside upa):
  off, a request counts for nothing and the verb answers `sound is turned off by your admin`. Limit: a page in a session other than `main` whose
  AudioContext was made before its sound was first routed keeps playing into `main`'s sink until it reloads.
  `test/sound-test.mjs` (the bookkeeping), `test/sound-tap.browser.mjs` (end to end on a phone viewer: the button, the
  tap, the tone decoded, off; a gesture-free viewer plays at once; needs PulseAudio), `test/sound-route.browser.mjs`
  (each session's sound in its own sink, also after an MCP server exits or another CDP client resets the overrides),
  `test/sound-noaudio.browser.mjs` (U9: no audio output, or the stream refused: the speaker stays on and says why,
  "No audio from this page" / "Sound is off in Settings", and retries until sound comes; never a flip back to mute).
  A view that is on but gets no sound reports it (POST api/sound `problem`), and browser_audio answers
  `sound on, but no sound reaches <device>: <reason> (the live view keeps trying)`.

Settings reach the tool through the agent's `browser_settings` verb; the MCP server keeps them in
`state/settings.json` (at most once a minute) for the canvas backend and the guard. Outside upa: `KRIYA_BROWSER_AUDIO=1`,
`KRIYA_BROWSER_DISPLAY`, `KRIYA_BROWSER_DISPLAY_SITES`.

## Downloads

Every process that drives the browser sets `Browser.setDownloadBehavior({behavior: 'allowAndName', eventsEnabled})`
(again before each verb: Chromium resets it when the connection that set it closes) and follows
`Browser.downloadWillBegin` / `downloadProgress`. A download is attributed to the session whose tab started it
(frameId = target id); when it completes it is moved (copied when Chromium is another user, so the file is the agent's)
from the broker's `<run>/transfer/incoming/<guid>` to
**`<DOWNLOAD_DIR>/<session>/<original name>`** (`name (2).ext` if taken; the first process to claim the file moves it)
and logged in `state/downloads.jsonl`.

`DOWNLOAD_DIR` (default `state/downloads`, i.e. `/agent/tools/web-browser/state/downloads/<session>/`) comes from the
environment, else from `env.DOWNLOAD_DIR` in `manifest.json` (upa doesn't pass manifest env to tools, so the tool
reads it itself; a relative path is relative to the tool folder). Set it to e.g. `/shared/Downloads` to share them.

`browser_act` understands, joined with "and" / "then" / ",": `click|double-click|right-click|tap X`,
`type 'text' into X` (appends after the field's content; a search box is replaced), `type 'text'` (focused field, at the cursor),
`replace X with 'text'` / `clear X and type 'text'` / `set X to 'text'` / `fill X with 'text'` (replace),
`search for 'text'` (search box + Enter), `press Enter|Tab|Escape|ctrl+a|page down [twice]`, scrolling (below),
`hover X`, `select 'option' from X`, `clear X`, `go back|forward`, `reload`,
`open <url>`, `wait N`. Anything else is treated as "click <it>", except a step that starts with "scroll": a scroll is
never a click (a "scroll …" it can't read is refused, nothing done). A step that fails stops the chain with
`FAILED: …` in the line. If a click opens a new tab, the tool (and the stream) follow it.

### Scrolling (`lib/scroll.mjs`)

A scroll is a mouse wheel at a point, so what is under that point scrolls, as for a person: an open cart drawer, a
modal's list, an `overflow: auto` panel. It never clicks (a shop's floating "Scroll to Top" button included).
- **Where:** by default the topmost visible scroll container: an open drawer or dialog wins over the page behind it,
  else the page (or a full-height app's main scroller). A target names another: `scroll down in the cart drawer`,
  `scroll down 3 times inside [12]` (`browser_read({elements: true})` lists scroll containers as
  `[12] cart drawer (scrolls) "Your cart" (at 0/2015px)`), `scroll the list near 'Subtotal'`, `scroll the page down`.
- **How far:** `scroll down|up` (80% of the container's height), `half a page`, `a page`, `N pages`, `a bit`, `a lot`,
  `500px`, `N times` / `twice`; `scroll to the top|bottom [of the drawer]`; `scroll until 'X' is visible` (inner
  containers too); `scroll to X` (brings an element into view).
- **What moved:** `scrolled down → cart drawer "Your cart" scrolled 420 px down (420/2015px)`, or
  `→ nothing scrolled (end of the cart drawer "Your cart")`. A container at its end hands over to the one around it in
  the same layer, but never out of a drawer or dialog to the page behind it. A container that ignores the wheel is
  scrolled by script (the line says so).
- **The live view** uses the same primitive for the panel's clicker (`POST api/scroll {dir, frac, watch, x?, y?}`):
  the panel's configured scroll actions (Settings → Clicker: scroll-down / scroll-up / page-down / page-up, by default
  a double or long ▼ / ▲ in review mode) wheel the remote page at the user's pointer, else at its topmost scroll
  container (web/browserscroll.js).
- **Scrolling while watching** (item 104, `lib/watchscroll.mjs`, `app/watchscroll.js`): that scroll also works while
  the user has NOT taken control, when the panel's setting "Scroll the live browser without Take control" (Settings →
  Clicker, on by default, per browser) says so (`watch: true`). It is the only input that passes without control:
  clicks, keys, the mouse wheel on the view, drags and paste still need Take control, and the assistant keeps every
  other control. The view's status line says "Scrolled by you: …". Off: as before, only with control (else 409 and the
  panel's "Take control …" hint).
  - **The assistant mid-step:** a user scroll waits for the step to end (every MCP call marks `step[-<session>].json`
    while it runs; stale after 3 min). After 15 s it is refused as `busy` ("The assistant is in the middle of a
    step …"), never applied mid-step, so it can't land between the assistant's grounding and its click. Between
    steps nothing breaks: `[n]` re-resolves where the element is now (refused when scrolled away), descriptions are
    grounded afresh, and the next result says `[the user scrolled the live view N× since your last step …]`.

### Typing text (`type '…'`, `browser_type`)

**For long text (emails, forms), use `browser_type`**: `browser_type({text, target?, mode?: "append" | "replace",
session?})` takes the text as a parameter, so nothing in it is ever read as an instruction. `\n` in the text is a line
break / new paragraph in a textarea or a rich editor (inserted as text through `Input.insertText`, not as Enter key
presses, so a chat box that sends on Enter does not send half a message), a space in a one-line input.

In `browser_act`, **everything between the opening quote and its closing quote is the text**: it is never scanned for
` on `, ` in `, ` into `, `then`, `and` (`type 'Regarding the advance of Rs 1,00,000 that I paid on 7 October, …'`
types all of it). Straight and curly quotes (`'…'`, `"…"`, `‘…’`, `“…”`) are accepted, mixed. A closing quote is one
followed by the end, punctuation, or a word the instruction goes on with (`into`, `in`, `on`, `to`, `then`, `and`, …),
so apostrophes stay inside (`'I don't know'`, `'the kids' toys'`); quotes of the same kind inside are matched in pairs
(`'press 'Save' in the toolbar'`); `\'` is a literal quote; with no closing quote the rest of the instruction is the
text. The JSON form `type {"text": "…", "target": "…", "mode": "replace"}` takes any text. Unquoted text
(`type hello into the search box`) splits off only a target that names a field (`… box/field/body/editor/[n]`).
Words after the quoted text that are not a target (`type 'x', blah`) fail the whole instruction before anything is
done.

Into a named field the text is **appended** after its content, as typing at its end: the caret goes to the end
first (an input/textarea: `setSelectionRange`; a contenteditable rich editor such as Gmail's message body: after the
last text, inside the last block, before a trailing `<br>`). Add the separating space/newline yourself. The words
`replace X with '…'`, `overwrite X with '…'`, `clear X and type '…'`, `clear and type '…' into X`,
`type '…' into X, replacing its content` / `(replace)`, `set X to '…'` and `fill X with '…'` replace it (select all,
then type); `search for '…'` still replaces the search box. **A search box** (`input type=search`, role
`searchbox`, a combobox whose type/name/label/placeholder says "search") is **replaced** by default, since an agent
re-typing a query means a new query (`(a search box: replaced its 9 chars; …)`); `append '…' to X` or
`browser_type({mode: "append"})` appends there too. Without a target the text goes in at the focused field's
cursor. The result says how much the field held and holds now: `typed "…" (81 chars) into textbox "Message Body" at
(375,234) [dom] (appended after its 35 chars; it now holds 116)`.

Password fields and vault-filled ones (`data-kriya-vault`) are refused, by target and when focused: `refused: … is a
password field: type vault values with browser_fill_secret, never as text (nothing typed)`; their values never appear
in a result. An untrusted worker's browser has no `browser_type` (read only).

## Element list (`browser_read({elements: true})`, `lib/dom.mjs`)

Better than reading the HTML: the visible interactive elements of the viewport, one compact row each, numbered:

```
[12] button "Actions for gpu-box" @1213,143 · in: row "gpu-box 100.64.0.7 linux"
[7] textbox "Search machines" = "gpu-box" @412,96
[8] textbox "Password" (filled) @640,96
[3] checkbox "Remember me" (checked) @88,140
[21] button "Apply" (focused) @559,432 · in: dialog "Confirm settings"
… 34 more below: scroll for more
```

Per row: index, role (button, link, textbox, searchbox, checkbox, select, tab, menuitem, …, `clickable` for a
div with a click cursor), accessible name (aria-labelledby, aria-label, `<label>`, text, alt, placeholder, title,
an icon's `<svg><title>`), state (checked/unchecked, selected, pressed, expanded/collapsed, disabled, focused), a
field's value (**never** for a password, a field inside `[data-kriya-vault]`, or `autocomplete` cc-number / cc-csc /
one-time-code: those show `(filled)`), the point the click will use (a point that really hits the element: covered
elements are left out, so behind a modal dialog only the dialog is listed), and a short context: the dialog/menu,
the table row / list item text (so identical icons in repeated rows differ), else the section/form/nav title. Open
menus and dialogs, open shadow roots and same-origin iframes are included. Up to 150 rows, in reading order. The
output is wrapped as untrusted content like every read.

`browser_act "click [12]"` (also `type 'x' into [7]`, `hover [3]`, `select 'India' from [9]`, `double-click [4]`)
acts on exactly that element of the session's **latest** list: the page keeps a handle to each listed element under
a generation id, and the element must still be attached, have the same role and name, and be visible; otherwise
the step is refused with one line (`not done: [12] is now button "…", not button "…"; browser_read({elements: true})
again (nothing else was clicked)`). Typing into an index that is not a text field is refused too.

## Click accuracy (`lib/ground.mjs` locate, `lib/act.mjs`)

- **Screenshots are of what is on screen.** CDP's `Page.captureScreenshot` clip is in document coordinates, so it
  starts at `visualViewport.pageLeft/pageTop`; 1 image px = 1 CSS px, so a model's coordinates are click
  coordinates (`Tab.screenshot(format, quality, {region, zoom})` also takes a viewport crop for a second pass).
- **DOM first, by accessible name.** Before any vision call (in every grounding mode): an element whose accessible
  name equals the quoted name (`click the button named 'Actions for gpu-box'`, also `named X` without quotes) or the
  whole description (`click the Open settings button` → "open settings"), case and spaces ignored, wins; a field's
  **value** never counts as its name (the DOM fallback scores a value only weakly). Identical names (repeated
  rows) without a deciding kind fall through to the next stage.
- **Rows.** `the ⋯ / three-dots button in the gpu-box row`, `the delete button in the row for gpu-box`: the visible
  row (tr, role=row, li, listitem, article) whose text contains the key (a cell equal to it, then word-bounded, then
  the smallest row), then the control in it (an icon-only or "more/actions/options/menu" control for dots words, else
  by name words). If the row is there but nothing in it fits (a canvas icon), the vision model gets a **crop of
  just that row** (2× for a short row) and its answer is mapped back; with no DOM row, the model is asked for the row
  first, then for the control inside the crop.
- **Containers are not buttons.** When the description names a button/icon/link/checkbox/tab/dots, a vision answer
  whose box is > 40 % of the viewport, or a point on a non-control main/section/div with ≥ 5 controls inside, is set
  aside (the DOM's match is used if there is one) and otherwise refused: `refused: "the gear icon": LocateAnything
  pointed at a large container (a box of 86% of the screen (main#main there)), and nothing else fits; nothing clicked`.
- **What a click changed.** A snapshot before and after each click/hover (URL, open dialogs and menus, the target's
  aria-expanded/checked/pressed, focus, a MutationObserver count, scroll) adds one phrase: `→ menu opened`,
  `→ dialog opened`, `→ expanded`, `→ unchecked`, `→ focused textbox "Search"`, `→ page changed (3 DOM changes)`,
  `→ page changed (new URL)` or `→ nothing changed` (then stop and look instead of retrying). Two small evaluations,
  a few ms.

## Pop-ups (`lib/popups.mjs`)

The tool deals with the pop-ups in the way of a task by itself, and every result line says what it closed. On by
default; off with the browser setting `popups: false` (`KRIYA_BROWSER_POPUPS=0`; the launchpad's org setting
`browserPopups: false`), then banners and overlays are left to the agent.

- **When.** After `browser_open` loads a page, and before each `browser_act` / `browser_type` step that acts on an
  element. One page scan (a 7×9 grid of hit-tests through open shadow roots; each hit's outermost fixed, sticky or
  modal ancestor is a *layer*, plus the consent managers' own containers) finds them; it costs a few ms.
- **Cookie / consent banners** (OneTrust, Cookiebot, Didomi, Quantcast, TrustArc, Usercentrics, Sourcepoint,
  CookieYes, Complianz, Osano, Klaro, iubenda, Termly, Axeptio, CookieConsent, Shopify, Borlabs, Ketch, and any layer
  that talks about cookies/consent/your privacy): the first of *Reject all / Decline / Deny / Refuse / Continue without
  accepting*, else *Only essential / Necessary only*, else the banner's **settings** and there *Reject all* or *Confirm
  my choices / Save* with nothing switched on, else its close ×. *Accept* only when it is the one choice there is (an
  "OK, got it" notice). Buttons inside a cross-origin consent iframe (Sourcepoint, TrustArc) are read through the
  iframe's own target and clicked at their place on the page. Results: `closed cookie banner (OneTrust) (declined:
  "Reject All")`, `closed cookie banner (only essential, via its settings: "Manage preferences" → "Confirm my
  choices")`, `closed cookie banner (CookieConsent) (accepted: the only option: "Got it")`.
- **Remembered per site** (`state/popups.json`, by host without `www.`): the button that worked, the consent manager
  and the cookies the choice set. Next time that button is clicked at once; a banner that comes late is waited for
  (up to 3 s) after the load unless those cookies are already there. Without memory the load waits up to 1.5 s only
  when a consent manager's script is on the page.
- **Overlays not part of the task**: newsletter/sign-up and promo modals ("10% off"), app-install banners ("Open in
  app"), an open chat widget (Intercom, Drift, Zendesk, HubSpot, …), "Start with AI"/what's-new panels and toasts:
  closed with their ×, *Close*, *No thanks*, *Not now*, *Maybe later*, *Continue on web*, *Minimize* (a small
  unlabelled button in the layer's corner last), else Escape. Their call-to-action (*Subscribe*, *Open in app*,
  *Start a conversation*, *Try it now*, …) is never clicked: only close words count. A collapsed chat launcher is left
  alone unless it covers the click. An unknown modal is never closed on its own. Results: `closed newsletter pop-up
  ("×")`, `closed promo dialog (Escape)`, `closed chat widget ("Minimize")`.
- **The agent's own pop-ups stay.** A layer that the agent's click opened (it appeared with the click and its words
  are the click's, or it is not a promo kind), or that the instruction names ("type x into the newsletter box",
  "click Accept in the cookie banner", a button label of the layer, "the dialog/pop-up/banner"), is left alone.
- **Covered clicks.** Before a click (and before clicking into a field to type), the point is hit-tested: when the top
  element is in a fixed/sticky layer that does not hold the target, a banner or overlay of the kinds above is closed
  and the target found again, once (`closed chat widget ("×"); clicked button "Help" …`); anything else refuses the
  click: `not clicked: "Buy now" is covered by a dialog "Terms of sale" (div is on top there); close it first …`. A
  vision-grounded target (no exact element) is only cleared of pop-ups, never refused.
- **Pop-up windows and new tabs** (window.open, `target=_blank`: Google sign-in, payment/OTP pages): after every step
  the tabs the session's tab opened (`Target.getTargets` openerId) are checked; a new one becomes the session's tab
  (the live view follows it) and the following steps act there: `clicked link "Sign in with Google" → opened pop-up
  "Sign in - Google Accounts"`. The way back is kept (`state/sessions/<name>.json` `openers`): when the pop-up closes,
  the session is back on the tab that opened it, in the same call or the next (`→ pop-up closed, back on "Shop"`).
  `browser_tabs` still lists and switches tabs (a switch forgets the way back). A pop-up a page opens on its own
  later is followed by the next call.


### Each pop-up in its own canvas tab (`lib/popuptabs.mjs`, 1.13.0, BR3)

Off by default. The live view's ⚙ menu has the switch **Each pop-up in its own canvas tab** (`POST /api/popuptabs
{on}`, kept in `state/popuptabs.json`; it wins over the browser settings `popupTabs`: the org's `browserPopupTabs`,
`KRIYA_BROWSER_POPUP_TABS=1`). On: a pop-up window or new tab the session follows gets a canvas tab of its own,
"Pop-up · <title>" (`canvas_open_tool` with state `{session, tab, popup: true}`), a live view pinned to that browser
tab (`?tab=<id>`: no strip, a "pop-up of session …" line), once per pop-up, and only while the session's own live view
is on the canvas (browser_show). When the pop-up closes its canvas tab is closed too (`canvas_close`; a view still
open on it says it closed); browser_close closes them all. The session's own view and the assistant behave as with
the switch off (BR2: the assistant acts on the pop-up, the strip shows it). The MCP servers open the tabs (they have
the agent's token).

## Grounding

1. **A vision grounding service** such as LocateAnything-3B or Holo (GUI/visual grounding, the same LocateAnything-style
   API): the viewport JPEG (1 px = 1 CSS px) + the description → `POST /v1/locate` (`task=gui`, temperature 0) → a
   box; the click lands on its centre. Which ones: the `vision` services in the launchpad's **Settings → Services**
   (the agent server passes them to this tool, because the manifest declares `"services": ["vision"]`:
   `UPA_SERVICE_VISION_LIST`, all of them with labels and tokens, the default first; `UPA_SERVICE_VISION_URL` /
   `_TOKEN` / `_TIMEOUT_MS`, the default, from older agent servers), or `LOCATE_URL` (+ `LOCATE_TOKEN`) as an override
   of them all. Checked with `GET /health` (cached 20 s per service).
2. **DOM fallback** (when no vision service is set up, it is unreachable or it finds nothing): visible clickable
   elements scored on the description's words against their text, aria-label, placeholder, title, alt, name,
   `<label>`, plus the element kind ("button", "link", "box/field" → editable) and position words ("top right").
   Off-screen matches are scrolled into view. With no vision service configured, this is the only path.

The result says which one found each element (`[Holo + zoom]`, `[LocateAnything]`, `[dom]` = the DOM match,
`[element list]` = an index from `browser_read({elements: true})`). Before either, the DOM-first stage of *Click
accuracy* runs (exact accessible names, rows).

**The agent's own choice: only `dom` and `locateanything`.** `browser_act` / `browser_find` take
`grounding: "dom" | "locateanything"` for that one call (the session's saved choice stays; e.g. DOM first, and on
"not found" the same instruction with locateanything). `browser_grounding({use})` called by the agent saves only
those two (`locateanything` = the vision service whose label says LocateAnything, else id `la`/`locate`); any other
model (Holo, "+ zoom") is a user-only choice from the live view's dropdown or Settings, and the agent gets a
one-line refusal.

**Switching (per session, no restart).** The live view's header has a dropdown: each vision service by its label
(the part before a parenthesis: "LocateAnything (vision grounding)" shows as *LocateAnything*), **<name> + zoom** for a
service that does its own zoom-in pass, and **DOM only**. Green = the chosen model answers; amber = DOM only, or the
chosen model is unreachable (actions fall back to the DOM; the tooltip says so). A choice applies to that session's
next action and becomes the agent's default for sessions that never chose (a new worker's), kept in
`state/grounding.json` (`{default, sessions: {<session>: choice}}`), which every MCP server and the canvas backend read
on each call. A choice is a service id, `<id>+zoom` or `dom`; one whose service was removed falls back to the default
service. The assistant can do the same with `browser_grounding`, limited to `dom` and `locateanything`. `GET/POST api/grounding?session=` (`{choice}`) is the
backend's side; `api/status` and the stream's `state` events carry `{choice, name, vision, reachable, options}`.

**Zoom** is the service's own option, not the tool's: `zoom=true` on `POST /v1/locate` (Holo: a second pass on a crop
around the first guess, upscaled ≤2×, mapped back to the screenshot's pixels; about twice as slow, so the timeout is
doubled). The tool offers "+ zoom" only for a service whose `GET /v1/tasks` lists `options.zoom` (Holo does,
LocateAnything does not; probed once, cached 10 minutes).

**To use a vision service:** in the launchpad, Settings → Services → Add, kind **vision**, its host and port (e.g.
the GPU machine on your network), then **Test**. Add a second one (its own id) to switch between them; **Make
default** picks the one used unless the live view says otherwise. Agents pick up a changed address at once; a new
host or port needs a restart of the agent so its firewall lets it through, and a new or removed service needs one so
this tool's processes get the new list. Note LocateAnything's licence is non-commercial (Holo's is Apache-2.0).

## Canvas app

`app.start` = `start.sh` → `server.mjs` on `$PORT` (upa proxies `/tools/web-browser/app/`). One backend serves every
session: the page takes its session from `?session=` in its URL, else the canvas item's state (`{session}`, set by
`browser_show`), else `main`, and passes it on every call (`api/stream?session=…`). For each watched session it
attaches to that session's tab, runs `Page.startScreencast` and sends JPEG frames as **Server-Sent Events**
(upa's proxy streams HTTP but does not proxy WebSockets). A closed session shows "closed"; a downloads chip in the
status bar shows the count, the last file and its size (path in the tooltip), or the one in progress. The page shows the URL bar (back / forward /
reload / type a URL), a status line with the last action, a box + dot where the assistant clicked or looked (from
`state/event.json`, written by the MCP server), and **Take control**: clicks, wheel, keys and paste go back as
`POST api/input?session=` → CDP `Input.dispatch*` on that session's tab only (without control the view sends none of
them; only the clicker's scroll passes, see Scrolling). Esc twice hands control back. While the user has control, results carry a
`[the user has taken control in the canvas]` note.

Standalone: `PORT=8231 node server.mjs`, open `http://127.0.0.1:8231/?session=main`.

## Browser process

`lib/browser.mjs`: Chromium (`$CHROMIUM_PATH`, `/usr/local/bin/chromium`, or Playwright's) runs detached (headless or on
the virtual display, see *Engine*), with its profile in `state/profile` (logins and last tabs survive restarts), viewport
1280×800. The MCP servers, the app backend and the guard share it; whichever finds it gone (crash, reboot) starts it
again (a lock file prevents double starts).

**No debugging port (SEC1, 0.4.12).** Chromium runs with `--remote-debugging-pipe`, held by one small broker,
`lib/browserd.mjs`, which serves every client on a Unix socket (`lib/sockcdp.mjs`: NUL-framed JSON; the DevTools JSON
endpoints `/json/list|new|close|version` plus one connection per page or the browser; a target's
`webSocketDebuggerUrl` is `kriya-browser:page/<id>`, and `CDP.connect` takes it). Each client gets its own CDP
sessions over the one pipe. A page client sees a plain page connection, and the frames it auto-attaches stay its own.

- **In the agent image** Chromium and the broker run as the user `kriya-browser`, started through
  `sudo -n -u kriya-browser bin/kriya-browserd` (the one sudoers rule). The profile is kriya-browser's (0700), and
  the socket is `/var/lib/kriya-browser/browserd.sock` (group agent), where the session user can't put a fake browser.
  `docker/browser-user` (entrypoint) moves a 0.4.11 profile over in place, so sign-ins are kept.
- **Otherwise** (no such user, a data folder that doesn't keep file owners, `KRIYA_BROWSER_ISOLATE=0`) both run as the
  caller, over the pipe all the same, with the socket in `state/browserd/`. `placement()` in `lib/sockcdp.mjs` decides
  from the profile's owner. `state/engine.json` says which (`isolated`, `isolation`).
- **What the broker refuses every client:** dumping cookies (except a private session's context), `file:`, `chrome:`,
  `devtools:` and `view-source:` pages, downloads outside `<run>/transfer`, and uploads of its own files. Uploads are
  staged in `<run>/transfer/uploads` (group agent) and copied again into `<run>/sealed` (its own) before Chromium sees
  them.
- Logs: `state/browserd.log` (the broker's start), `<run>/chrome.log` (Chromium).
- Tests: `test/browserd-test.mjs` (unit), `test/isolation.container.sh` (a 0.4.11 container: upgrade, uid, no
  port, refusals).

## Files

- `lib/controls.mjs` (menus, dates, dropdowns, sliders, drag, scrolling), `lib/files.mjs` (uploads, PDFs, allowed
  paths), `lib/relogin.mjs` (HTTP logins, expired sessions), `lib/tables.mjs` (tables, CSV/XLSX), `lib/permissions.mjs`
- `lib/netlog.mjs` (network capture, redaction, list/detail views, HAR), `lib/netcapture.mjs` (`browser_network`,
  `flow_to_tool`), `lib/flowtool.mjs` (flow analysis, tool generation), `lib/flowruntime.mjs` (the generated tools'
  runtime: in-page fetch, approvals, compact results); `test/netcapture-test.mjs` (unit), `test/apisite.mjs` +
  `test/netcapture.browser.mjs` (live: record, redact, generate, run the generated verbs; docs/NETWORK-CAPTURE.md)
- `test/site.mjs`: the local test site with every tricky case (`node test/site.mjs` serves it on a free port);
  `test/browser-core-test.mjs` drives all of them over stdio (its own Chromium and state, a fake agent server for the
  vault verbs). The agent server's half (`vault_http_auth`, `vault_unlock_pdf`) is `test/vaultweb-browser.test.ts`
  (PDF part needs `qpdf`, or `UPA_QPDF`).
- `manifest.json`, `mcp.mjs` (verbs), `server.mjs` + `start.sh` (canvas backend), `app/` (canvas UI, Kriya brand)
- `lib/browser.mjs` (Chromium + CDP client + sessions + tab commands), `lib/ground.mjs` (the vision services, the
  per-session choice + DOM fallback), `lib/act.mjs` (instruction parser + actions + markers), `lib/dom.mjs` (in-page element list, index resolution,
  exact-name and row matching, container check, before/after snapshots), `lib/downloads.mjs` (download handling)
- `lib/engine.mjs` (launch flags, identity, GPU and display decisions), `lib/guard.mjs` (identity and audio routing on
  every target), `lib/display.mjs` (Xvfb), `lib/audio.mjs` (PulseAudio, sinks, Opus capture), `lib/private.mjs`
  (private sessions), `lib/settings.mjs` (the browser settings), `lib/sound.mjs` (browser_audio)
- `test/engine-test.mjs` (unit), `test/engine-browser-test.mjs` (real Chromium: identity, GPU fallback, two private
  sessions signed in as different users at once, audio tone in the live view, the virtual display; the audio and display
  parts skip without PulseAudio/Xvfb)
- `test/e2e.mjs`: `node test/e2e.mjs /tmp/wb-e2e` runs on its **own** Chromium and state (`/tmp/wb-e2e/state`,
  downloads in `/tmp/wb-e2e/downloads`; `E2E_REAL_STATE=1` for the real one) and drives the MCP server over stdio:
  example.com → "Learn more" → iana.org, read, screenshot, back, DuckDuckGo search, scroll, tabs, then the canvas app
  in a second headless Chromium (live frame, URL, click marker, take control); then two sessions in parallel (w-a on
  example.com, w-b on a local site: open, find and act at the same time; reads don't cross; main untouched), a
  download (local server, `Content-Disposition: attachment`) saved under its name, a second one as `name (2)`,
  `browser_downloads`, the w-b canvas view with its downloads chip, per-session take control, `browser_tabs`, and
  closing sessions (`main` refused). Screenshots: `canvas-app.png`, `canvas-session.png`.
- `test/ground-test.mjs`, `test/grounding-test.mjs` (`npm run test:tools`): the service lookup; switching per
  session against two fake services (zoom sent only for "+ zoom", DOM only, fallbacks, persistence).
- `test/accuracy-test.mjs` (real Chromium, fixture pages `test/accuracy-site.mjs`, PNG decoder `test/png.mjs`, two
  fake vision services): the screenshot after scrolling, the element list and `click [n]` (stale index refused), the
  quoted name vs a search box holding it, row-scoped targets in DOM and vision (row crop), container refusal and
  "nothing changed", per-call `grounding` and the agent's `browser_grounding` limited to dom / locateanything.
- `test/grounding.browser.mjs` (`npm run test:browser`; `node test/grounding.browser.mjs [shots-dir]`): the live
  view's dropdown against the canvas backend on its own Chromium and state, with light/dark screenshots.
