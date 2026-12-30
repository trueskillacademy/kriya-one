# web/app: the control panel's own modules

[`web/app.js`](../app.js) is the panel's entry point and nothing more: it loads the shared modules of `web/` in a fixed
order, then these, then starts them in order. Plain ES modules, no framework, no build step; served at `/ui/app/…`.

## Layers

A module imports only from rows below its own, never sideways into a cycle
([`scripts/lint-imports.mjs`](../../scripts/lint-imports.mjs), part of `npm run lint`, fails on a cycle and on an
import of a file that isn't there). Any of them may import the shared modules of `web/` (`/ui/voice.js`,
`/ui/kit/kit.js`, …); none of those import from here.

```
app.js            the entry: load order, then the boot wiring
boot              the state, the live stream
chat · controls · worker-strip
settings-menu · workers · pane-fullscreen
fleetmap
master-status · review-mode · voice-ui · voice-only · tools · memory · terminal · deletes · lifecycle · publish
canvas
status-dot · talk · worker-strip-view
approvals · composer · read-aloud · updates · wake
cues · idle
layout · render · timers
api · dom · state · worker-strip-model
```

## Modules

| File | Owns | Imports (from here) |
|---|---|---|
| [dom.js](dom.js) | `h()`, Markdown (`md`), file links, `time`, `gist`; the fixed elements `$messages`, `$input`, `$body`; `toast`, `toastAction` | – |
| [api.js](api.js) | `ORIGIN` (this tab's name), `api()` | – |
| [state.js](state.js) | the store `S`; `reviewOn`, `activeWorkers`, `workersTitle`, `focusedItem` | – |
| [render.js](render.js) | `invalidate()`, the one flush per frame, `settle()`, `toastLater()`; the painter registry (`registerPainter`) | dom, state |
| [layout.js](layout.js) | the phone's Chat / Canvas tabs (`reveal`, `canvasNews`), the keyboard fit, the TV layout (`tvOn`, `setTv`, `applyTv`, `renderTvLine`), theme button, clock | dom, state |
| [timers.js](timers.js) | the usage timers and the break nudge; `activityBeat` | api, dom, state |
| [cues.js](cues.js) | `sent()` and the cues after a send (`landed`, `turnStarted`), the bell button (`setBeeps`) | dom, timers |
| [idle.js](idle.js) | input as activity (`markActive`, `watchFrame`), the focus taken back when idle (`focusSink`) | dom, timers |
| [approvals.js](approvals.js) | `tapDecide()` (a decision on the panel's own card or bar), `denyButton()` (Deny on each of them), `pendingApprovals()` | api, cues, dom, state |
| [via.js](via.js) | what pressed a voice button (`viaOf`: mouse, touch, pen, keyboard), for the shortcut tip | – |
| [composer.js](composer.js) | the message box, Send (it also sends a take being recorded: Settings → Voice), attachments and their uploads, `tryPrompt` | api, cues, dom, layout, state, via |
| [read-aloud.js](read-aloud.js) | which new messages this tab speaks (`speakNew`), the early SAY line (`speakEarly`) | api, cues, dom, state |
| [wake.js](wake.js) | keep the screen awake (Screen Wake Lock, `web/wakelock.js`) while a take, a reply or a request from this tab runs (10 minutes at most), and a while after the last tap | state |
| [updates.js](updates.js) | background updates: the pill, play / dismiss, auto-play, `reportActive` | api, cues, dom, render, state |
| [status-dot.js](status-dot.js) | the status dot (`renderBlob`) | approvals, dom, state |
| [talk.js](talk.js) | the Talk button; a voice take for the assistant or about the item on screen; the shared voice actions (`toggleTalk`, `toggleAnswer`, `startTake`, `sendTake`, `cancelTake`, `onTalkStart`, `onTalkSend`; `voiceActions` = start, send, cancel, toggle as their aliases, also `window.kriyaVoice`) the keyboard shortcuts, the composer's Send and voice-only mode call | api, composer, cues, dom, state, via |
| [canvas.js](canvas.js) | the tabs, the item on screen (`frame`), its bar and approval bar, `focusItem`, `setView`, `step`, a page's `UPA.decide`, the splitter; the view registry (`registerView`) and review mode's hooks (`registerReviewUi`) | api, approvals, composer, cues, dom, idle, layout, render, state, status-dot |
| [terminal.js](terminal.js) | the Agent console view (⋯ → Agent console; "Terminal" before 0.4.17); the screen box that follows its output only at the bottom (`termBox`) and its poll (`termPoller`) | api, canvas, dom, state |
| [devterm.js](devterm.js) | ⋯ → Terminal, the developer terminal (server/devterm.ts): the first-time warning, then xterm.js over its WebSocket | api, canvas, dom, state, icons, panelauth |
| [tools.js](tools.js) | the Tools view | canvas, dom, state |
| [lifecycle.js](lifecycle.js) | CV2: canvas lifecycle pill & one-click selector popover on `.item-bar`, plus the canvas switcher drawer (`#btn-canvases`) with lifecycle filter chips non-destructive "Close all temporary" and CV3's "Recently closed" (`GET /api/canvas/closed`, `POST /api/canvas/<id>/reopen`) | api, canvas, dom, state |
| [publish.js](publish.js) | PUB1: per-app Publish / Status button on `.item-bar`, `⋯` menu entry, and docked panel ON THE APP for publishable apps (`app.json`); hidden for personal Kriya tools | api, canvas, dom, state |
| [memory.js](memory.js) | the Memory view | api, canvas, dom, state |
| [master-status.js](master-status.js) | the top bar's status chips (full and compact), the thinking strip, Compact / Clear / Interrupt / Restart | api, canvas, dom, layout, render, state, status-dot |
| [review-mode.js](review-mode.js) | review mode: on / off, full screen, its keys, its controls and approval bar, `reviewScroll` | api, approvals, canvas, dom, render, state, status-dot, talk, updates |
| [pane-fullscreen.js](pane-fullscreen.js) | NAT-CHATFS1: chat full-screen and canvas full-screen toggles (per session), Esc exit, voice phrases, and chat scroll for clicker ←/→ | dom, review-mode, state |
| [voice-ui.js](voice-ui.js) | the speaker button, desk pause, the listening pill, hands-free, the voice chip and check | api, canvas, dom, state, status-dot, talk, updates |
| [voice-only.js](voice-only.js) | voice-only mode: one big button (start, send, cancel, Repeat, back to the full panel), `setVoiceOnly`; the bar's switch on a phone | dom, state, talk, wake |
| [workers.js](workers.js) | the Workers view: the list (filters, older ones folded) and a worker's detail (timeline, result, message box, screen), host workers, the watchdog's line; `openWorker` | api, approvals, canvas, dom, fleetmap, render, state, terminal |
| [worker-strip-model.js](worker-strip-model.js) | NAT-WSTRIP1: pure data normalization (also the preview's task, latest note and question), priority sorting, 15-min recent filter, elapsed/relative formatting, and width-based capacity for the worker strip | fleetmodel |
| [worker-strip-view.js](worker-strip-view.js) | the worker strip itself: tiles, engine logos, state / host badges, "+N" overflow, and the small preview of a worker (hover, click, tap; a sheet on a narrow screen), whose Open details leads on; `workerStrip({ root, source, selected, open, openAll })`. The OS view's Kriya window has it too (../universe/kriya/strip.js) | worker-strip-model |
| [worker-strip.js](worker-strip.js) | NAT-WSTRIP1: that strip docked above Classic's composer; Open details in its preview opens the worker in Workers | canvas, layout, render, state, worker-strip-view, workers |
| [fleetmodel.js](fleetmodel.js) | FG1: the Fleet map's data without the DOM: `buildFleet`, `nodesFor` (the > 8 rule), `engineCounts`, `needsUpdate`, `fleetSummary`, `taskOf` | – |
| [fleetmap.js](fleetmap.js) | FG1: the Fleet map view (`fleet`, ⋯ → Workers → Fleet map) and its button in the Workers view (`fleetEntry`); `GET /api/one/fleet`; the `fleet` painter | canvas, dom, fleetmodel, render, state |
| [settings-menu.js](settings-menu.js) | the sliders menu, `settings()` (opens the Settings dialog) | api, cues, dom, layout, master-status, state, timers, updates, voice-ui |
| [chat.js](chat.js) | messages and cards (approval, audio, handoff), Play again, the patched message list that follows only at the bottom, `upsertMessage` | api, approvals, canvas, dom, layout, read-aloud, render, state, workers |
| [controls.js](controls.js) | the panel's actions handed to the ⋯ menu (Keyboard shortcuts, Connect to Telegram), the keyboard shortcuts (`/ui/shortcuts.js`), the clicker, the gamepad, the scroll keys, Point & say, approvals by voice | most of the above |
| [boot.js](boot.js) | `load()`, the event stream (`connect`), catching up (`resumed`), Kriya One's header extras | most of the above |

## How the pieces meet

- **State, then a repaint.** A feature changes `S` and calls `invalidate('chat' | 'master' | 'canvas' | 'tabs' |
  'workers' | 'watchdog' | 'updates' | 'review')`. `render.js` draws each dirty part once before the next frame,
  through the painter its feature registered (`registerPainter('chat', renderChat)`): the renderer imports no feature.
- **A repaint patches, it never rebuilds.** Whatever updates while someone looks at it (the workers' rows and
  detail, the chat, a screen, the canvas tabs, the top bar's chips, the updates pill) keeps its nodes: a painter draws
  through [`keyed` / `sync` / `followScroll`](../kit/README.md#livejs-keyed-sync-followscroll) of `web/kit/live.js`, so
  the focus, the scroll position, a half-typed input and a running animation survive every event, and nothing shifts
  (fixed-height rows, tabular numerals, a screen box of a fixed height). A view's painter is called on every repaint
  of the canvas: it mounts once and patches after that. [test/nojitter-browser.test.ts](../../test/nojitter-browser.test.ts)
  holds it to that.
- **Calling up goes through a registration.** The canvas draws a view through `registerView('workers', renderWorkers)`
  and review mode's controls through `registerReviewUi({ … })`; neither `canvas.js` nor `render.js` imports the
  modules above them.
- **A variable several modules read lives in one of them.** Its owner exports it (`export let frame`: imports of it
  are live, read-only) and a function for anyone else who must change it (`setViewTimer`, `setOneChips`,
  `chatToBottomNext`, `toastLater`). What many features read and write is a field of `S` (`S.speakOn`,
  `S.voiceTurn`).
- **Loading a module is quiet.** At load a module may look up its elements, give its own buttons their handlers,
  draw them once and register painters. Listeners on the window or the document that others depend on, timers and
  the first requests are in one exported function per module (`startTimers`, `wireControls`, `watchIdle`, `wireVoice`,
  `wireCues`, `wireUpdates`, `startReviewMode`, `boot`), and `app.js` calls them in the order the panel has always
  run them: listeners on the window fire in the order they were added.

## Adding to it

Put a new feature in its own file with a header comment that says what it owns, import only from lower layers, and
add it to the table and to `app.js`. If something below needs to call it, register a function there instead of
importing upward.
