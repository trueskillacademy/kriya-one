# Integrator Notes — NAT-CHATFS1 & NAT-SHELL2 (`ws/055-chatfs`)

- **Branch**: `ws/055-chatfs` (branched off `ws/054-shell` at `e50c92c`, so all 0.5.4 shell/toolset/kriya-tool/lang/tools work is included).
- **Worktree**: `/home/abhishek/working_projects/myprojects/kriya-one-worktrees/055-chatfs`
- **Status**: Committed locally on `ws/055-chatfs` as two separate DCO signed-off commits (NAT-CHATFS1 first, NAT-SHELL2 second). No push, tag, build, or publish performed.

---

## Feature 1: NAT-CHATFS1 (Chat & Canvas Full-Screen + Clicker Scroll Remap)

Implements two independent "fill the whole screen" pane toggles in the panel UI, designed for hands-free voice + presentation clicker use:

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

- **NAT-CHATFS1**:
  - `node --test test/panefs.test.ts test/clicker-map.test.ts test/voiceapprove.test.ts` — **69/69 passed**.
  - `CHROMIUM_PATH=... node --test test/panefs-browser.test.ts` — **5/5 passed** (headless Chromium, light + dark).
  - `node --test test/reviewmode.test.ts` — **2/2 passed**.
- **NAT-SHELL2**:
  - `node --test test/shell-soft.test.ts test/toolset.test.ts test/worker-toolset.test.ts test/ossengines.test.ts` — **29/29 passed**.
  - `CHROMIUM_PATH=... node --test test/toolset-browser.test.ts` — **1/1 passed**.
- **Lint & typecheck**:
  - `npm run lint` — **clean** (`tsc --noEmit`, `lint-js`, `lint-kit`, `lint-imports`, `lint-native-copy`, `lint-pending-calls`, `release-no-test-hooks`, `release-identity`, `release-notes`).

---

## Feature 2: NAT-SHELL2 (Soft "Shell + Read-Image Only" Conditioning for Unsupported Engines)

Adds an opt-in **soft steering** fallback for engines that cannot hard-restrict tools via CLI flags (**Codex**, **Antigravity**, **OpenCode**), sitting right alongside NAT-SHELL1's hard "Worker toolset" control without modifying hard-restricted engines (Claude Code, Local/Claude, Pi, Qwen Code).

### What Changed (NAT-SHELL2)

1. **Opt-in tick-box per engine & per worker**:
   - **Settings → Assistant → Engines** (`web/one/cards/engines.js` for Codex & Antigravity; `web/one/cards/ossengines.js` for OpenCode & Codex): renders a tick-box `"Prefer shell + read-image only (soft steering via system instruction)"` right inside the "Worker toolset" control when `!SHELL_SUPPORT[harness]`. Not shown for Claude Code / Local / Pi / Qwen.
   - Persisted per engine in `engineDefaults[id].shellSoft` (`server/engineregistry.ts`) and `OssEngine.shellSoft` (`server/ossengines.ts`).
   - Per-worker override via `spawn_worker({ ..., shell_soft: true|false })` and `spawn_host_worker({ ..., shell_soft: true|false })` (`server/verbs.ts`, `server/workers.ts`, `server/hostworkers.ts`, `server/hosts/hostworkers.ts`). Inherits the engine's `shellSoft` when omitted; explicit `false` overrides an engine default.
2. **Soft system-instruction injection (no tool removal)**:
   - `server/toolset.ts`: `SOFT_SHELL_INSTRUCTION` (`"Shell-first preference (soft): Prefer to work with only a shell and (for vision models) reading images; reach any other capability (read, write, search, fetch) through the shell; avoid using other built-in tools."`), `softShellSupported(harness)`, `resolveToolset(..., { shellSoft })`, and `shellRulesLine(r)` returns `SOFT_SHELL_INSTRUCTION` when `!slim(r) && r.shellSoft`.
   - `slim(r)` stays `false` and `mode` stays `'full'` — tools stay present and hard-restricted engines (Claude/Pi/Qwen) are completely untouched.
   - Flows automatically into local workers (`codex.ts`, `agy.ts`, `opencode.ts` via `workerRules`) and host workers (`server/hosts/enginehost.ts`, `codexhost.ts`, `agyhost.ts`).
3. **Worker card distinction (`web/app/workers.js`)**:
   - Keeps NAT-SHELL1's `"Tools the model got"` (`toolsShown`) showing the actual full tools, and adds a distinct `"Shell preference"` row (`"shell-first (soft) — system-instruction steering; full tools remain available"`) when `w.shellSoft` is true.

### Files Added / Modified (NAT-SHELL2)

- **Added**:
  - `test/shell-soft.test.ts` — unit & integration tests covering `softShellSupported`, `resolveToolset`, `shellRulesLine`, built-in & open-source engine persistence, per-worker inheritance/override, local & host worker system-instruction injection, and non-interference with hard-restricted engines.
- **Modified**:
  - `server/toolset.ts` — `SOFT_SHELL_INSTRUCTION`, `SOFT_SHELL_BADGE`, `softShellSupported`, `Resolved.shellSoft`, `resolveToolset(..., { shellSoft })`, `shellRulesLine`.
  - `server/store.ts` — `shellSoft?: boolean` on `HostWorkerSpec` and `Worker`.
  - `server/engineregistry.ts` — `EngineDefault.shellSoft` load/save (only for unsupported harnesses).
  - `server/ossengines.ts` — `OssEngine.shellSoft` load/create/update/view/hostEngine (only for unsupported harnesses).
  - `server/workers.ts` — `shell_soft`/`shellSoft` inheritance/override in `spawnWorker` & `spawnOn`, `workerToolset`, `workerView`.
  - `server/verbs.ts` — `shell_soft` optional boolean on `spawn_worker` & `spawn_host_worker`.
  - `server/hostworkers.ts` & `server/hosts/hostworkers.ts` — `shellSoft` forwarding, inheritance, persistence, and view.
  - `server/hosts/codexhost.ts`, `server/hosts/agyhost.ts`, `server/hosts/enginehost.ts` — inject `shellRulesLine(w.toolset)` into Codex `AGENTS.md`, Antigravity `.gemini/GEMINI.md`, and OpenCode `AGENTS.md`.
  - `web/one/cards/engines.js`, `web/one/cards/ossengines.js` — soft shell-first tick-box inside Worker toolset control + `shell-first (soft)` summary/chip.
  - `web/app/workers.js` — `"Shell preference: shell-first (soft) …"` row on worker card.

### Expected Merge Conflicts (NAT-SHELL2)

- `server/toolset.ts`, `server/workers.ts`, `server/engineregistry.ts`, `server/ossengines.ts`, `web/one/cards/engines.js`, `web/one/cards/ossengines.js`, `web/app/workers.js`: localized additive hunks next to NAT-SHELL1's `toolset` lines; merge cleanly.

### How to Try NAT-SHELL2

1. Open **Settings → Assistant → Engines**, expand **Codex** or **Antigravity** (or an **OpenCode** open-source engine).
2. Under **Worker toolset**, tick **"Prefer shell + read-image only (soft steering via system instruction)"** and save.
3. Spawn a worker on that engine (or pass `shell_soft: true` / `shell_soft: false` on `spawn_worker`).
4. Inspect the worker card in **Workers**: `"Tools the model got"` still reports full tools, and `"Shell preference"` displays `shell-first (soft)`. The worker's `AGENTS.md` / `GEMINI.md` contains the soft shell-first instruction.

