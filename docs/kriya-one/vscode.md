# VS Code on the canvas

Kriya One shows VS Code in the browser ([code-server](https://github.com/coder/code-server), MIT) as a canvas item.
On a native install it is downloaded the first time it is opened (NAT-VSC1); when that isn't possible, the assistant
offers the desktop VS Code installed on the computer. The user opens it from the ⋯ menu → **App** → **VS Code** (a
folder picker); the assistant opens it with `code_open`, `code_diff` and `code_focus`.

## Where it comes from

- **code-server, fetched at run time (native installs)**: not in the installers. The first `code_open` / `code_diff`
  (or the picker's Open, or Settings → Code & files → VS Code → **Download now**) downloads the pinned release for this
  OS and CPU (`server/vscodeinstall.ts PINS`: code-server 4.150.0 for macOS arm64 / x64, Windows x64, Linux x64 /
  arm64, each with its SHA-256) into `~/Kriya/vscode/code-server-<version>-<platform>` (`KRIYA_VSCODE_HOME`;
  `KRIYA_VSCODE_MIRROR` for a mirror of the release folder, same hash). The archive streams in with its hash computed as
  it comes and resumes after a break (Range); one whose hash isn't the pinned one is deleted, never unpacked. It is
  unpacked in Node (no tar program): no absolute or `..` paths, no link out of the folder, no path through a link, a hard
  link only to a file unpacked before. Then: GitHub Copilot's extension, `@vscode/copilot-api`, the Copilot agent runtime's
  binaries (`@microsoft/copilot-sdk-<platform>`, about 220 MB) and the Mermaid preview are taken out; the **licence check** (code-server's `LICENSE` is Coder's MIT licence, the built-in extensions MIT, no
  bundled npm package `SEE LICENSE IN …`, `UNLICENSED` or proprietary); bundled npm packages with a known High CVE
  are replaced by the fixed release from the npm registry (`tools/vscode/dep-pins.json`, sha512-pinned: undici, ws,
  tar in 4.150.0), and the install stops if one is left; Kriya's extension goes in; `lib/node <release> --version`
  must answer the version. Only then is it renamed into place with `.kriya-install.json` (hash, licences, what was
  patched). It runs with the release's own Node (`lib/node`, `lib/node.exe`: its native modules are built for it).
  Its settings, state and extensions: `~/Kriya/vscode/data` (blocked to the assistant's guarded commands, like
  `state/`). Never under the agent's `state/` or `.one/` (NAT-WIN3), and nowhere a guarded command can write.
  While it downloads, the VS Code item on the canvas shows the progress and turns into VS Code by itself; a verb
  answers `installing: "downloading"` and the file or diff it asked for is queued until VS Code has loaded.
  Settings → VS Code: **Not installed** (Download now) / **Downloading** (MB of MB) / **Setting up** (the step) /
  **Ready** (Remove: the release goes, its data stays) / **Failed** (the reason, Try again) / **Not available** (no
  build for this computer) / **Off** (`KRIYA_VSCODE_DOWNLOAD=0`).
- **Desktop VS Code (the fallback)**: when code-server can't be downloaded (offline, no build, downloads off), `code_open`
  answers 409 with the offer: the user's own VS Code (`code` / `code.cmd` on the PATH, or the macOS app;
  `server/vscode.ts findDesktopVsCode`); the assistant asks, then `code_open({folder, desktop: true})` opens it there
  (and the picker opens it there directly when the canvas can't have VS Code). `code_diff`, `code_run` and
  `code_state` need code-server.
- **`KRIYA_CODE_SERVER_DIR`**: a code-server release of one's own (tests, a hand-made one; the Docker image's
  `/opt/code-server` before 0.5.0). Kriya doesn't download then.
- Kriya's own extension, `kriya-control` (`tools/vscode/kriya-control/`), is a built-in extension of the release (copied
  in again when it changed: an upgraded Kriya brings its own). Extensions the user installs come from Open VSX only
  (`EXTENSIONS_GALLERY` in `tools/vscode/start.mjs`), never Microsoft's marketplace. Licences: THIRD_PARTY_LICENSES.md.

## Starting, stopping, the way in

- It is the built-in tool app `tools/vscode` (no MCP server). The first request for `/tools/vscode/app/` starts it
  (`server/apps.ts ensureApp`, like every tool app, `tools/vscode/start.mjs`): `<its node> <code-server> --socket … --auth
  none --disable-proxy --disable-telemetry --disable-update-check …` behind start.mjs's token-checking front door on
  127.0.0.1:$PORT, its settings, state and extensions in `~/Kriya/vscode/data` on a native install
  (`KRIYA_VSCODE_DATA`; else `~/.local/share/code-server`). It binds to loopback only; no port is published.
- It is stopped when nothing has used it for `UPA_VSCODE_IDLE_MIN` minutes (default 15) and no window is open (an
  open VS Code window holds a WebSocket, which counts as an open request).
- The way in is the panel's canvas origin (port + 100), like every tool app: the panel mints a canvas token with its
  panel token (`POST /api/canvas-origin/token`), loads `/_c/<token>/tools/vscode/app/?folder=…` and the server proxies
  HTTP and WebSockets to code-server (`server/vscode.ts serve`, `upgrade`; `server/apps.ts proxy`, `proxyUpgrade`). No
  token, an expired one or one for another item: 401 / 403 / 404, on either port. code-server has no password of its
  own: the panel's sign-in is the gate. The Host header is kept, so code-server's own WebSocket Origin check works;
  Kriya's sign-in cookie is taken off every request before it reaches code-server. While a VS Code window is
  connected, its canvas token doesn't expire for idleness (24 hours at most, as for every canvas token).
- It runs in the canvas origin as a real origin (not the opaque sandbox: VS Code needs storage and workers), like the
  other tool apps there; it can't reach the panel (another port, another origin). VS Code's terminal and extensions run as
  you, on this computer.
- **The terminal is not in the native guard.** code-server, its extensions, its terminal and a program started under
  the debugger run as you, like a desktop VS Code: they are not wrapped by the OS guard that holds the assistant's own
  commands (docs/kriya-one/COMMAND-JAIL.md). Workspace trust stays on (`tools/vscode/enforce-settings.mjs`: a folder
  the assistant opens starts in Restricted Mode, and no automatic tasks), and `code_run` can't hand VS Code another
  shell (a profile, an executable, its arguments or environment) or open VS Code's settings or keybindings.
- When VS Code can't open there, the panel frames it on its own port, and the server answers a page that says which check
  failed (`server/vscode.ts needsCanvasOrigin`; the panel passes `kriya-why`, 0.4.11 VSC3):
  - **Kriya restarted** (`token`): the canvas token was refused (403) because the panel page is from before a restart
    (panel tokens live in the server's memory). The panel reloads itself when nothing would be lost (empty message box,
    nothing spoken or heard, no reload in the last 20 s); otherwise a banner stays at the top, "Kriya restarted — reload
    to reconnect VS Code", with **Reload**. It checks on every stream reconnect, when the tab is back in view
    (`visibilitychange`) and when a canvas token is refused. There is no silent renewal: a panel token is given only to
    a real page load.
  - **Plain-http address** (`insecure`): the panel is on `http://` at an address other than this computer (a LAN IP).
    That isn't a secure context: the browser sends no Sec-Fetch headers, so the page gets no panel token, and VS Code
    needs a secure context anyway. Use the HTTPS (tailnet) address, or `http://localhost` on the machine itself.
  - **Canvas origin unreachable** (`origin`): the browser can't reach port + 100 (a forwarder or proxy for the panel's
    port only). The panel keeps checking (also when the tab is back in view) and moves VS Code there once it answers.

## The assistant's verbs

| Verb | What |
|---|---|
| `code_open({folder?, file?, line?, column?})` | VS Code in front on the canvas with the folder open; a file at a line. With only `file`: the folder VS Code has open when the file is in it, else the file's repository, else its folder. |
| `code_diff({folder? \| file?, base?})` | VS Code's diff view (one file: the side-by-side diff; several: the multi-file changes view). |
| `code_focus()` | VS Code in front again; `on_screen` says whether an open page really shows it. |
| `code_run({command, args?})` | Any VS Code command in it (`vscode.commands.executeCommand`), checked against a denylist first; its result as JSON plus `now` (the active file:line, where the debugger stopped). VS Code in front (opened again when closed). |
| `code_state()` | What it shows: folders, the active editor (file, language, cursor, selection up to 4 KB), visible editors, tabs, a diff showing, the active file's diagnostics, the debug session (stopped at file:line), breakpoints, terminals. Not in front. |

Folders: only those the assistant can see (`server/vscode.ts roots`): the shared folder (`UPA_SHARED_DIR`,
`UPA_FILE_ROOTS`), the master's folder (drafts, notes), the micro apps (`$UPA_HOME/tools`), canvas pages
(`$UPA_HOME/canvas`), workers' folders and skills; never `$UPA_HOME/state` or `$UPA_HOME/.one`, also not through a link.

`base` in a git repository (the working tree, untracked files included, against):

- `auto` (default): `HEAD` when the folder has changes not committed yet, else `HEAD~1` (what the last commit changed);
- `HEAD`, `last-commit` (`HEAD~1`), `branch-point` (merge-base with origin's HEAD, `main` or `master`), `today` (the
  last commit before local midnight: everything changed today), or any commit, branch or tag;
- a repository with no commit yet, or only one: against the empty tree (everything is new).

A canvas page's version folder (`$UPA_HOME/canvas/<item>/v<n>`, not a git repository) is compared with its previous
version (or `base: "v2"`). Any other folder without git: refused with a plain message (409), which the assistant
passes on.

## In the OS view, and on another folder

- VS Code has a window of its own in the OS view (`web/universe/panels/tool.js`). It loads the folder of the canvas item,
  as Classic does, loads again when that folder changes, and moves to the canvas origin when that answers late.
  `code_open`, `code_diff` and `code_focus` open the window when it was closed; `code_run` does when no page shows VS Code.
- The server knows which VS Code pages are on a screen from their WebSockets (`server/vscode.ts pageLoaded`,
  `pageConnected`): `code_open` with a folder, `code_focus`, `code_state` and `canvas_check` answer from that.
  `canvas_check` asks the VS Code on the screen and does not open a second one, so it has no screenshot.
- Another folder is another page. Before it changes, the extension (`leave`) waits until what was just typed is written
  down: in the file with auto save (on by default), else in VS Code's backup, which comes back when that folder is
  opened again. That takes at most about 2.5 s, and no time when nothing is unsaved. What is not saved is named in the
  answer (`unsaved`).

## code_run and code_state (VSC2)

One general verb instead of many: `code_run` runs a VS Code command by its id, and the agent's notes
(`tools/vscode/notes.md`, appended to reference/tools/vscode.md) show the useful ones: debugging
(`workbench.action.debug.start`, `stepOver`, `continue`, `editor.debug.action.toggleBreakpoint`), walking a diff
(`workbench.action.compareEditor.nextChange` / `previousChange`), the terminal (`workbench.action.terminal.new`,
`sendSequence`), any extension's command. Arguments are JSON; `{"$uri": path}`, `{"$position": [l, c]}` and
`{"$range": [l, c, l2, c2]}` (1-based) become VS Code values. Helpers where raw commands are awkward: `kriya.reveal
{file, line}`, `kriya.breakpoint {file, line, on?}`, `kriya.debug {program, kind?: node|python}` / `{name}` (a
launch.json configuration) / `{config}`, `kriya.waitForStop`. Debug commands that move the program wait up to 5 s for
the next stop, so the answer says where it is.

The policy (`server/vscodecmds.ts`, checked in the server before anything is queued):

- typing into a terminal (`workbench.action.terminal.sendSequence`, `runSelectedText`, `runActiveFile`, `paste`,
  `runRecentCommand` …) only while **Settings → Code & files → VS Code → "Let the assistant type into VS Code's
  terminal"** is on (off by default; `vscode.terminalTyping`, which the assistant can only ask for: approval `ask`);
- always refused: extensions (install, uninstall, enable, disable, VSIX) and profiles; settings sync; accounts, sign-in,
  workspace trust; remote connections and tunnels; opening another folder or window, closing or quitting
  (`code_open` picks the folder); `git.push` / `publish` / `sync` / `clone` (outward: the assistant's own shell, where
  the guard asks); `workbench.action.url.openUrl` and the like; VS Code's internal `_` commands; `runCommands` (one
  command per call, each checked and logged);
- arguments: a `command:` link anywhere is refused; an outside URL handed to an opener is refused; every `$uri` and
  helper file must be in the folders the assistant can see (the same rule as `code_open`); 64 KB at most.
- No raw JavaScript eval. `workbench.action.reloadWindow` is allowed (it only reloads the frame; the extension comes
  back).

Every `code_run`, allowed or refused, goes into the audit log (`state/guard-audit.jsonl`, the launchpad's Audit
view): kind `verb`, tool `vscode`, action `code_run <command>`, the arguments (300 characters), the reason when refused.

A `code_run` / `code_state` command goes to one window only: the newest that has the folder open and polled in the
last 45 s (a tab closed or reloaded leaves an older one behind; one whose page has no connection left gets no command). One no window took within the wait is cancelled,
never run late. In the extension, a command that waits for the user (a pick, a prompt) is reported as still running
after 15 s (35 s for the debug helpers) and the channel goes on. Without VS Code on the canvas: `code_open({folder})`
first, said plainly (409); closed on the canvas: opened again.

## How the commands reach VS Code

A folder is the canvas item's state, so it is in the frame's URL (`?folder=`): a new folder reloads VS Code there. A
file to open or a diff to show is queued in the server for that folder; the built-in extension `kriya-control`
long-polls `GET /api/vscode-ext/next?folder=…&window=…` with this server's key (`KRIYA_VSCODE_KEY`, new on every
server start, in code-server's environment only, never on a command line) and runs each command with VS Code's own
commands (`vscode.open` with a selection, `vscode.diff`, `vscode.changes`), reading a base's text with `git show
<sha>:<path>` through a read-only `kriya-base:` document provider, then reports `POST /api/vscode-ext/done`. The
verb waits up to 20 s (`UPA_VSCODE_WAIT_MS`) and says whether VS Code did it, has it, or will when a panel shows it.
Every window with the folder open gets a command once, until one reports it done: a closed or reloaded tab leaves its
window running unseen for a while, and that one must not swallow it.

The same answer carries the panel's theme. VS Code follows the browser's light / dark (`window.autoDetectColorScheme`)
when the panel is on System; a panel set to Light or Dark tells the server (`POST /api/vscode/theme`, on load and on
every change), and the extension sets the matching theme. The last panel to say wins.

## Panel routes

`GET /api/vscode` (available, version, the folder open, the places), `GET /api/vscode/folders?path=` (the picker),
`POST /api/vscode/open {folder}`, `POST /api/vscode/theme {mode}`, `GET|POST /api/vscode/bridge {terminalTyping}` (the Settings card): signed in, on the panel's own port, never from a
canvas page (its token).

## Tests

`test/vscode.test.ts` (folders, base resolution, snapshots, the queue, the verbs, the idle stop),
`test/vscode-proxy.test.ts` (no way in without the panel's sign-in, on either port; HTTP and WebSocket through the
canvas origin; the extension's channel; with a stand-in code-server), `test/vscode-browser.test.ts` (a real
code-server: the menu, the picker, the folder, the diff view, a line, the theme; `KRIYA_TEST_CODE_SERVER=<an unpacked
release>`; screenshots with `SCREENSHOT_DIR`).
`test/vscode-run.test.ts` (the denylist, the setting, file arguments, the one-window protocol, the audit log, the
verbs and notes), `test/vscode-run-browser.test.ts` (a real code-server: code_state, a breakpoint, a Node debug
session stopped there, stepOver, nextChange in a diff, refused commands, terminal typing with the setting on, the
Settings card light and dark).
`test/nat-vsc1-install.test.ts` (NAT-VSC1: the pins, the unpacker's refusals, an install end to end with a stand-in
release: resume, SHA-256, licences, Copilot out, a pinned CVE fix, Kriya's extension; the verbs on a native install
while it downloads, when downloads are off or fail: the desktop offer and `desktop: true`),
`test/nat-vsc1-native-browser.test.ts` (a native instance, the real pinned release from a local mirror:
Settings not installed → code_open → the canvas shows the download → VS Code with the folder → code_diff, code_open
at a line, code_state, code_run, code_focus → Settings ready; light and dark;
`KRIYA_TEST_CODE_SERVER_ARCHIVES=<folder with code-server-4.150.0-<platform>.tar.gz>`).
