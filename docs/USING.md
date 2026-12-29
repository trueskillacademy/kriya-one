# Using an agent

Each Kriya agent is one assistant. Its server runs a long-lived Claude Code **master** session. You talk to it
in a web control panel with **chat on the left and a canvas on the right**. When it has work to show, it puts it on
the canvas (a page it wrote, or a tool's app such as the music player), asks for approval, and carries on
when you decide. It hands heavy work to **worker** Claude Code sessions, choosing each one's model, effort, folder,
task, method and the checks it must pass before it reports back.

See [ARCHITECTURE.md](../ARCHITECTURE.md) for the design.

## Opening it

In a Kriya install you open an agent from the launchpad, which signs you in to its panel. Over the network use an
HTTPS address (for example `https://<machine>.<tailnet>.ts.net:<port>/` with `tailscale serve`, or Kriya's own
[secure access](SECURE-ACCESS.md) without Tailscale): the microphone needs a secure origin. The first time, sign the agent in to Claude (Sign in to Claude: Claude Code's own `/login`, with a
Claude subscription or a Console account); Kriya never asks for or stores a Claude token.

The agent sessions run in a tmux server that outlives the agent server, so a restart of the server doesn't end them;
the next start re-attaches.

## Clearing and compacting the conversation

The two buttons above the chat:

- **Compact**: the assistant saves anything worth keeping to memory and skills and writes a summary of the
  conversation. The chat then keeps only its last 3 messages (and approval cards still pending), under a
  "Conversation compacted" marker that expands to the summary. The assistant continues in a new conversation that
  starts from the summary plus those 3 messages, verbatim. If a turn is running, compaction waits for it.
- **Clear** (blind): empties the chat and starts the assistant on a new conversation without saving anything. A
  running turn is interrupted. Memory files, skills, canvas items, workers and messages waiting in the inbox stay.

### Auto-compact

The assistant also compacts by itself when its conversation fills **70%** of the context window (the context level in
the panel's header). It is the same compaction as the button (memory saved first, then the summary), and the chat says
"Auto-compacted at 71% (threshold 70%)"; the header shows "Compacting…" while it runs. It only happens at a safe
moment: between turns (never in the middle of one), not while an approval it just asked for or a canvas review (Review
mode) is waiting for you, not while it owes you the result of something you are waiting for (an awaited watch), and
not within 10 minutes of the previous one. A deferred one is tried again after the next turn or within 30 seconds.

Workers in the agent's container get their own threshold, **80%**: between two of their turns a worker over it writes
a summary of its work, starts a fresh session and continues from its brief plus that summary (its progress shows
"Auto-compacted at …"). Host workers are not affected.

Set it in the launchpad: **Agent settings → Models → Auto-compact** for one agent (assistant and workers; empty = the
launchpad default, 0 = off), and **Launchpad settings → Conversations** for the defaults of every agent (owner/admin).
A change applies within a minute, without a restart. A standalone agent server (no launchpad) reads
`UPA_AUTOCOMPACT_PCT` and `UPA_AUTOCOMPACT_WORKER_PCT`.

## Skills: how it does recurring jobs

The assistant keeps how it does a recurring job as a **skill**: one folder per skill, `$UPA_HOME/skills/<name>/`, with
a `SKILL.md` (a description of what it does and when to use it, then the steps) and any small scripts it needs, in the
Claude Code Agent Skills format. Before a task it follows a matching skill; after a job that could come back, or when
you say "remember how to do this", it writes or improves one. Some come with it: `write-a-skill` (the format, with an
example), `audio-summary` (turns a thread, a file or a page into an audio file), `canvas-app` (a canvas app
with a backend that works on the first try), `meeting-coach-pack` (a Meeting Coach context pack, made with you in
the chat), `put-it-online` (an app of yours put online on Firebase Hosting, after your approval), `3d-studio`
(designs physical 3D parts on the canvas with sliders, physics, load estimates, build steps and STL/STEP/3MF
downloads) and `office-files` (Word, Excel and PowerPoint files, checked before you get them). The old
`master/workflows/*.md` became skills on the first start after the update (the originals are in
`workflows/.migrated/`). Read or edit them in the canvas's Memory view (Skills); in Kriya One, Settings → Work →
Skills turns each on or off, deletes one, and turns off learning new ones. More: [SKILLS.md](SKILLS.md).

## Workers on a local model

Besides Claude Code (and Codex, and Antigravity), a worker can run on **your own model**: `harness: local` is Claude Code itself, on a
model server you run, instead of the Claude plan. Set it up once in the launchpad: **Settings → Services → + Add a
service**, kind **llm**, the server's **host** (an IP address or name) and **port** (for example host `10.0.0.20`, port
`8186`), optionally a label and a token. **Fetch models** asks the server (`GET /v1/models`) which models it serves:
tick the ones agents may use and pick the default; a server without that list takes a model name typed by hand. Several
endpoints may be added; **Refresh models** on an endpoint's card fetches its list again later (a ticked model the
server stopped listing is marked, never removed by itself). The server must speak the Anthropic Messages API
(`/v1/messages` with streaming and tool use: vLLM, llama.cpp's server, LiteLLM). **Test** checks it; **Settings →
Providers** shows the default one as *Local · <model>*, reachable or not. Restart an agent once so its firewall lets
the address through.

Then ask the assistant for it ("do this on the local model"), or it picks it itself: `spawn_worker` (in the agent's
container) and `spawn_host_worker` (on this host) take `harness: 'local'`; the model defaults to the service's.
A local worker reports like any other (progress, questions, finish) and shows **Local · <model>**, with cost and context
"unknown". It never uses or bills your Claude plan: it starts with a Claude Code home of its own that has no login,
and every request goes to your server.

**What suits it**: bounded, mechanical jobs with a clear end (rename or reformat across files, apply a known fix in many
places, write tests to a pattern, convert data, summarize logs). Keep planning, debugging and anything ambiguous on
Claude. A local model's tool calls can fail (the worker then stalls and the assistant is told), and its context window
is usually shorter than the 200k Claude Code assumes: keep the brief and the folder small. Details:
[HARNESSES.md](HARNESSES.md#local-workers-claude-code-on-a-local-model).

## An agent on a local model, on Codex or on Antigravity

A whole agent can run on another harness, not only its workers: its assistant (the chat, the canvas, voice,
approvals, the watchdog) and, by default, its workers. In **New agent → Runs on** (or **Agent settings → Models → Runs
on** for an existing one) pick:

- **Claude Code** (the default): the Claude plan, with the assistant and worker models below it.
- **Local**: Claude Code on a model of your llm endpoints. The dropdown lists every model the saved endpoints offer as
  *model · endpoint name* (add one first: [Workers on a local model](#workers-on-a-local-model)). It needs no Claude
  login and bills nothing to the Claude plan; its firewall lets that endpoint through even if the endpoint is turned
  off for the agent in Services.
- **Codex**: OpenAI's Codex CLI, on the model you type (empty: Codex's default). Sign the agent in to Codex in
  **Settings → Providers** once it runs (your ChatGPT account or an OpenAI API key).
- **Antigravity**: Google's Antigravity CLI (`agy`), on the Gemini model you type, as `agy models` names it (for
  example *Gemini 4 Hydrogen (High)*; empty: its default). Sign the agent in to Antigravity in **Settings →
  Providers** once it runs: **Sign in to Antigravity… → Sign in with Google** shows a Google link; sign in with your
  Google account, copy the code Google shows and paste it into the box. Kriya passes it to agy, which keeps the
  sign-in; Settings → Providers then lists the models that sign-in offers. The first sign-in (or the first turn)
  installs agy in the agent (about 90 MB to download, 260 MB on disk) unless the image was built with `WITH_AGY=1`.

The tile and the panel header say what it runs on: *Claude*, *Local · <model>*, *Codex · <model>* or
*Antigravity · <model>*. A change in
Agent settings shows **Restart needed** and applies at the next restart; the chat and memory stay, and the assistant
starts a new conversation that carries the last messages over. What differs from a Claude agent:

| | Claude Code | Local | Codex | Antigravity |
|---|---|---|---|---|
| context % and auto-compact | shown; auto-compact at your threshold | "unknown"; auto-compact off (compact by hand) | "unknown"; auto-compact off | "unknown"; auto-compact off |
| cost, plan limits | shown; the 95 % hold | "unknown"; none | "unknown"; a usage-limit message is the reply | "unknown"; a quota message is the reply |
| a message sent while it works | waits for the next turn | waits for the next turn | waits for the next turn (the panel says so) | the same as Codex |
| compact / clear | new conversation from the summary | the same | a new Codex thread from the summary | a new agy conversation from the summary |
| its workers | Claude unless asked | local, on the same endpoint and model, unless asked | Codex, on the same model, unless asked | Antigravity, on the same model, unless asked |

**Which jobs suit a local agent**: an assistant for bounded, routine work where privacy or cost matters more than
judgment: summarising logs and documents, sorting files, filling templates, running known scripts and reporting,
mechanical edits across a folder. It follows the same instructions (canvas, approvals, say), but a local model
plans and recovers from mistakes less well, its context is shorter, and malformed tool calls stall a turn. Keep your
main assistant (and anything that needs careful planning, debugging or outward-facing actions) on Claude Code.

## Voice and hands-free

Speech uses two services you run on this machine or your network: a speech-to-text server (ASR) and a text-to-speech
server (TTS). Set them up in the launchpad under **Settings → Services** (kind `asr` and `tts`); until then voice is
off. The header shows when either is offline.

- **🎙 Talk** (or Tab, or F8): speak to the assistant. A live transcript previews while you talk; one full pass gives the
  final text when you stop.
- **🔊 Spoken replies**: what you say gets a spoken answer. The master starts replies to spoken messages with a
  `SAY:` line, which the TTS service reads out. Approval requests are announced. Typing makes the conversation silent again.
- **Play again**: every message with a spoken part (a reply's `SAY:` line, a progress note) has a small speaker button
  next to its time, in the history too. A press says it again in the same voice, after whatever is playing (never over
  it); the button shows a stop square meanwhile, and a second press stops just that line.
- **Results you wait for** ("push to prod, tell me when it's live") are read aloud where you asked, even much later.
  If that tab is gone by then (reloaded, closed, or the agent was updated in between), the tab you used last, one
  that's in view, reads it instead; with none open it waits in the updates pill (and on the phone as a notification).
- **Presentation clicker** (any wireless presenter; it acts as a keyboard), mapped by default as:

| clicker | does |
|---|---|
| press (Tab) | talk to the assistant; press again to send |
| double press (Tab Tab, or Enter) | answer the item on screen: with an approval pending, "approve …" approves (the rest becomes the comment) and anything else requests those changes; otherwise a note about the item |
| ▲ / ▼ (PageUp / PageDown) | previous / next canvas tab · ▼ while listening cancels · in review mode: scroll the page |
| hold ▲ (F5 / Esc) | say the last spoken reply again (or stop speaking) |
| hold ▼ (. / b) | cancel: the recording, then the speech, then the assistant's current turn |

A presenter that sends ▼ / ▲ itself for as long as it is held (no ". / b" or F5 / Esc), or one whose → / ← you
learned as next / prev, holds the same way: hold ▼ cancels, hold ▲ repeats (in review mode: half a page of scrolling).

Tab and Enter keep their keyboard meaning until the browser has seen a clicker-only key. The **Clicker playground**
(⚙ menu, or Settings → Clicker → Playground) draws the clicker and shows what each press would do, without running it;
Try runs one action on purpose.
Any other presenter (for example a Bluetooth Norwii N9S): Settings (the sliders icon) → **Clicker…** → **Learn a
button**, press it (once, twice or held) and pick what it does. Saved per browser; the table above is the default.
Non-text clicker keys (PageUp, PageDown, F5, learned F-keys …) act even while a text box has the focus; on a TV mini
PC the clicker bridge (`deploy/tv-kiosk/clicker-bridge`) holds the presenter exclusively, so nothing can swallow it.
- **Point & say**: review a canvas item by pointing at it. **Point** on the item bar (or a learned clicker button)
  turns on a soft spotlight that follows the mouse, a touch or the presenter's air mouse; a click drops a numbered pin,
  a drag draws a box; hold talk to say what should change (or type it). **Send review** posts one message with every
  pin, its note, the element under it and a screenshot with the pins drawn. **Last review** shows those pins again on
  the next version.
- **Point and comment (OS view)**: the target button in the title bar of every app window does the same for any app: tools,
  apps made with Add New App, Sheets, Document, Presentation, Whiteboard, Files, Settings. Tap where something should
  change and write or say what; the app itself does not react meanwhile. **Send all** posts one message with every comment,
  what is under it and a screenshot. **Cancel** or Esc leaves, and asks when there are comments. The wheel, or a finger that
  moves, scrolls the app; the pins go along. How it works and what each kind of app can do: docs/UNIVERSE.md, 11.
- **Live review (OS view)**: the same button, second choice, for apps you made: a copy changes while you talk or tap, and **Freeze**
  puts the design into the real app. docs/LIVE-REVIEW.md.
- **Review mode**: one canvas item, the focused one, fills the whole screen (and the browser goes full screen) to
  review it and iterate. On with the eye icon at the end of the tab row, **R**, the ⋯ menu, a learned clicker button or
  the assistant (`review_mode`); off with **Esc**, **R** or the button top right. A new version of the item, or another
  item the assistant focuses, shows by itself. A dot bottom left shows what the assistant is doing (hover or tap it);
  the voice overlay, Point & say, approvals, toasts and the updates pill stay. Every open panel of the agent follows.
  The clicker's ▲ ▼ scroll the item a page (80%) up / down instead of switching items (the page's own scroller, or
  its largest scrolling element in a full-height app); at the bottom another ▼ only nudges it. Switch items with
  **Alt PageDown / PageUp** or the ⌃ ⌄ buttons top right. Cross-origin URL items scroll only when they load
  the upa bridge (best effort).
  With your phone's live view reviewed (the android-device tool), ↑ ↓ and PageUp / PageDown scroll *inside the
  phone* instead: a short swipe per arrow, about a screen per page key (its status line says "↑↓ PgUp/PgDn scroll
  the phone"); ← → and keys learned for other actions (approve, changes …) keep their meaning. Settings → Clicker →
  **Phone scroll keys** turns it off (docs/APP-CANVAS.md, item 85).
- **Canvas versions**: every new version of a page is kept as v1, v2 …, but only the newest few per item (the
  launchpad's Launchpad settings → canvas → **Canvas versions to keep**, an organisation setting for every agent,
  default 5; owners and admins change it, agents pick it up within a minute). Versions with Point & say pins or a
  pending or approved approval are always kept, on top of that number, as the record; so is the one on screen. Older
  ones are deleted (folder and all). A version's own backend (a `start.sh`) stops after 5 minutes nobody looked at it
  and starts again when you do. **Write-sandbox rule for folder apps (`start.sh`)**: treat the app's version folder as
  read-only (each new version is a fresh snapshot); write persistent data and databases to `$APP_DATA` (kept across
  versions) or `/shared/<app>/`, and temporary files to `/tmp`. If `start.sh` crashes or fails to listen on `$PORT`,
  the canvas shows a styled diagnostic error page with the last ~25 lines of secret-scrubbed logs and the writable-path
  hint rather than a blank frame. A tool on the canvas (`canvas_open_tool`) has one live version: its state changes in
  place, and the panel shows no version picker for it.
- **Web browser live view** (`browser_show`): the header's **grounding** dropdown picks what finds the elements the
  assistant clicks for that browser session: each vision model of Settings → Services (e.g. *LocateAnything*,
  *Holo*), *Holo + zoom* (Holo's slower second pass zoomed in on its first guess, for small targets) or *DOM only*
  (the page's text). It applies to the next action, no restart, and is remembered for the agent; green = the model
  answers, amber = DOM only or the model is unreachable. Details: tools/web-browser/README.md § Grounding.
- **Hear the browser**: ask *"turn on the browser speaker"* and the assistant turns the live view's sound on for its
  browser session (even when Launchpad settings has "Stream audio to the live view" off). Phones and most browsers
  start sound only after a tap, so the live view shows a big **Tap to hear** button: one tap and it plays. *"Turn the
  browser sound off"* stops it. An admin can forbid this in Launchpad settings → browser & gpu → **Agents may turn on
  browser sound** (on by default); then the assistant says sound is turned off by your admin.
- **TV layout** (`?tv=1`, Settings, or the launchpad's setting): the canvas full screen, large type, the latest reply
  as one line, the chat as a drawer. For a mini PC on a TV in kiosk mode see [docs/tv-kiosk.md](docs/tv-kiosk.md).

## Run by hand (without the launchpad)

Requirements: Node 24+, `tmux`, `jq`, and Claude Code (`claude`) signed in. The renderer uses Chromium from the
Playwright cache (`npx playwright install chromium`) or `CHROMIUM_PATH`.

```bash
npm install
./run.sh             # or: npm start, bin/upa
# open http://127.0.0.1:7800
```

| Variable | Default | |
|---|---|---|
| `UPA_HOME` | `~/UnifiedAssistant` | memory, skills, canvas versions, tools you make, state |
| `UPA_PORT` / `UPA_HOST` | `7800` / `127.0.0.1` | |
| `UPA_PASSWORD` | none | required unless `UPA_HOST` is a loopback address (then unset means no login) |
| `UPA_MASTER_MODEL` / `UPA_MASTER_EFFORT` | `opus` (the newest Opus) / `medium` | |
| `UPA_SERVICES_FILE` | `/run/upa/services.json` (the launchpad's Settings → Services) | speech and other service endpoints |
| `UPA_ASR_URL` / `UPA_TTS_URL` / `UPA_TTS_VOICE` | unset (voice off) / unset / the service's default | speech, when there is no services file |
| `UPA_HTTPS_URL` | set by `run.sh` from Tailscale | shown when the mic needs HTTPS |
| `UPA_WORKER_MODEL` / `UPA_WORKER_EFFORT` | `sonnet` / `medium` | defaults when the master doesn't choose |
| `UPA_LIMIT_GRACE_MS` | `60000` | how long after a Claude plan reset a worker waiting for it is woken (server/limits.ts; new worker turns wait at 95% of the 5-hour window) |
| `UPA_WATCHDOG_MIN` | `15` | how often the watchdog checks work in flight (`0`: off unless turned on in Settings → Watchdog) |
| `UPA_TMUX_SOCKET` | `upa` | `tmux -L upa attach -t upa-master` to watch or type into the master |
| `UPA_FILE_ROOTS` | | extra folders (colon-separated) the UI may show files from |
| `UPA_FILE_LINK_DAYS` | 7 | how long a stable download link (`/dl/…`, the file downloader's Copy link) lasts, and the longest one a tool may ask for (server/filelinks.ts) |
| `UPA_CANVAS_VERSIONS` | `5` | versions kept per canvas item without a launchpad (under one: its "Canvas versions to keep") |
| `UPA_APP_IDLE_MIN` | `5` | minutes before an unused canvas version backend (`start.sh`) is stopped |
| `UPA_TOOL_CHECK_S` | `20` | how long a tool's start-up check waits after a change (toolguard.ts) |

Tool secrets go in `$UPA_HOME/state/secrets.env` as `KEY=value`. A tool whose files an outside service must fetch by
URL needs `UPA_PUBLIC_BASE_URL` (a public https URL that reaches this server, e.g. `tailscale funnel 7800`; only
`/public/` is served without a password).

Agent sessions live in tmux and survive server restarts: the server re-attaches to them, and conversations resume
with `--resume`.

## Develop

```bash
npm run check   # tsc
npm test        # unit tests + an end-to-end test of the server, MCP server, both tools and speech (agents off;
                # the speech round trip is skipped when the speech services aren't running); files run side by side
npm run test:changed   # only the test files your changes touch (CONTRIBUTING.md, Tests)
```

TypeScript runs directly on Node (type stripping), so there's no build step. The UI in `web/` is plain ES modules.
