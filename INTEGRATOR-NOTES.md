# Integrator Notes — NAT-CHATFS1 (`ws/055-chatfs`)

- **Branch**: `ws/055-chatfs` (branched off `ws/054-shell` at `e50c92c`, so all 0.5.4 shell/toolset/kriya-tool/lang/tools work is included).
- **Worktree**: `/home/abhishek/working_projects/myprojects/kriya-one-worktrees/055-chatfs`
- **Status**: Committed locally on `ws/055-chatfs` (DCO signed-off). No push, tag, build, or publish performed.

## What Changed

Implements **NAT-CHATFS1**: two independent "fill the whole screen" pane toggles in the panel UI, designed for hands-free voice + presentation clicker use:

1. **Canvas full-screen toggle (`body.canvas-fs`)**
   - Expands `#canvas-pane` to fill the entire viewport (hiding header `.top`, `#chat-pane`, `.splitter`, `.tv-line`) while keeping `.canvas > nav.tabs` visible for tab switching and toggling back to the `chat | canvas` split.
   - Separate from Review mode (`body.review` / `/api/review-mode` / `review_mode` verb): does not require a canvas item, does not sync across tabs, and CSS rules are gated with `:not(.review)` so Review mode always continues to work cleanly.
   - Reachable via `#btn-canvas-fs` (next to `#btn-review` in `.tabs`), the `⋯` menu, `Esc` (when not typing / no clicker Escape claim), and voice phrases (`"full screen canvas"`, `"expand canvas"`, `"maximize canvas"`, `"toggle canvas full screen"`, `"exit full screen"` / `"minimize canvas"`).
   - Remembered per browser session in `sessionStorage` (`upa.panefs`).

2. **Chat full-screen toggle (`body.chat-fs`)**
   - Expands `#chat-pane` to fill the entire viewport (hiding header `.top`, `#canvas-pane`, `.splitter`, `.tv-line`, `#worker-strip`) so long assistant replies are fully readable, with comfortable max line measure (`min(92%, 920px)`).
   - Toggling off restores the exact original split position and `--chat-w` width.
   - Reachable via `#btn-chat-fs` in `.chat-bar`, the `⋯` menu, `Esc`, and voice phrases (`"full screen chat"`, `"expand chat"`, `"maximize chat"`, `"toggle chat full screen"`, `"exit full screen"` / `"minimize chat"`).
   - Remembered per browser session in `sessionStorage` (`upa.panefs`).
   - Chat full-screen and canvas full-screen are mutually exclusive (`'none' | 'chat' | 'canvas'`). Entering either while in Review mode cleanly exits Review mode.

3. **Clicker LEFT/RIGHT remap in chat full-screen**
   - While chat full-screen is ON (`chatFullscreenOn() === true`), presentation clicker **LEFT** (`ArrowLeft` / `KEY_LEFT`) scrolls `#messages` **UP** and **RIGHT** (`ArrowRight` / `KEY_RIGHT`) scrolls `#messages` **DOWN** (75% of viewport height per press, smooth on single press, instant on key repeat).
   - **UP/DOWN** (`PageUp` / `PageDown` / `ArrowUp` / `ArrowDown`) keep their usual action (e.g. stepping canvas tabs).
   - Works for both direct keyboard events and Kriya Host / TV bridge clicker events (`fromBridge`), while preserving normal cursor movement in text inputs for keyboard typing and preserving modified shortcuts (`Ctrl+ArrowLeft` / `Ctrl+ArrowRight`).
   - Completely OFF when chat full-screen is OFF (including during normal split view, canvas full-screen, and Review mode).

## Files Added / Modified

- **Added**:
  - `web/panefs.js` — pure DOM-free state helpers, `sessionStorage` load/save, voice phrase parser (`parsePaneFsPhrase`, `applyPaneFsPhrase`), clicker remap predicate (`chatClickerScrollDir`), and voice-hook registry (`initPaneFsVoice`, `paneFsFromVoice`).
  - `web/app/pane-fullscreen.js` — panel UI module wiring `#btn-chat-fs`, `#btn-canvas-fs`, `Esc`, `sessionStorage` restore, `scrollChatBy`, and voice phrase handling.
  - `test/panefs.test.ts` — unit tests for state transitions, session persistence, voice phrase parsing/safety, and clicker remap scoping.
  - `test/panefs-browser.test.ts` — headless Chromium Playwright tests covering both toggles, session persistence across reload, voice phrases, clicker LEFT/RIGHT scroll + UP/DOWN preservation + remap OFF check, Review mode coexistence, and light/dark themes.
  - `INTEGRATOR-NOTES.md` — this file.
- **Modified**:
  - `web/index.html` — added `#btn-chat-fs` in `.chat-bar` and `#btn-canvas-fs` in `.canvas > nav.tabs`.
  - `web/style.css` — added `body.chat-fs:not(.review)` and `body.canvas-fs:not(.review)` layout rules and `.tab-act.on` / `.chat-bar .fs-btn.on` active styles (uses `--ts-*` tokens for light/dark/high-contrast).
  - `web/clicker.js` — wired `chatClickerScrollDir` in `onKey` and `bridgeChatScroll` in `fromBridge`.
  - `web/app/talk.js` — checked `paneFsFromVoice(text)` in `talkToAssistant().deliver` (alongside `isDictatePhrase` and `approvalFromChat`).
  - `web/app/controls.js` — added Chat full screen / Canvas full screen items to `initLaunchpad` (`⋯` menu), excluded `chatFullscreen` from `pokedClicker`, and passed `chatFullscreen` + `chatScroll` to `initClicker`.
  - `web/app.js` — imported and called `startPaneFs()` right after `startReviewMode()`.
  - `web/app/README.md` — documented `pane-fullscreen.js` in the layer diagram and module table.

## Expected Merge Conflicts with Other 0.5.5 Branches

- **`web/index.html`**: `.chat-bar` (around `#btn-clear`) and `.canvas > nav.tabs` (around `#btn-review`) — trivial 1-line button additions; keep both sides if another 0.5.5 branch adds a toolbar button.
- **`web/app.js`**: import list and boot sequence next to `startReviewMode()` — keep `startPaneFs()` after `startReviewMode()`.
- **`web/app/controls.js`**: `initLaunchpad` menu array and `initClicker` handler object — additive entries; merge cleanly.
- **`web/style.css`**: new section right after `.tab-act` (~line 1298) — self-contained block.
- **`web/clicker.js`**: imports, `onKey` top check, and `bridgeChatScroll` right before `bridgeReviewScroll` — small, localized hunks.

## How to Try It

1. Start the dev server from this worktree:
   ```sh
   KRIYA_MODE=one UPA_HOME=/tmp/kriya-chatfs node server/main.ts
   ```
2. Open the panel in a browser:
   - Click the maximize button in the **Chat** header bar (`#btn-chat-fs`) or say **"full screen chat"** → chat expands to fill the screen, hiding canvas and top chrome. Press clicker **← / →** (`ArrowLeft` / `ArrowRight`) to scroll up/down through long replies; **PageUp / PageDown** still step canvas tabs. Click the minimize button, press **Esc**, or say **"exit full screen"** to restore the split.
   - Click the maximize button in the **Canvas** tab bar (`#btn-canvas-fs`, left of Review mode) or say **"full screen canvas"** → canvas fills the screen while keeping the tab bar visible; click again or say **"exit full screen"** to restore the split.
   - Reload the tab while either toggle is active to verify per-session persistence.
   - Click the Review mode button (`#btn-review` / `R`) to confirm Review mode still works independently.

## Verification Run

- `node --test test/panefs.test.ts test/clicker-map.test.ts test/voiceapprove.test.ts` — **69/69 passed**.
- `CHROMIUM_PATH=... node --test test/panefs-browser.test.ts` — **5/5 passed** (headless Chromium, light + dark).
- `node --test test/reviewmode.test.ts` — **2/2 passed**.
- `npm run lint` — **clean** (`tsc --noEmit`, `lint-js`, `lint-kit`, `lint-imports`, `lint-native-copy`, `lint-pending-calls`, `release-no-test-hooks`, `release-identity`, `release-notes`).
