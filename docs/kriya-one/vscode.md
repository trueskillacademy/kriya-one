# VS Code on the canvas

Kriya One ships VS Code in the browser ([code-server](https://github.com/coder/code-server), MIT) and shows it as a
canvas item. The user opens it from the ⋯ menu → **App** → **VS Code** (a folder picker); the assistant opens it with
`code_open`, `code_diff` and `code_focus`.

## In the image

`docker/one.Dockerfile` downloads the code-server release for the platform (`CODE_SERVER_VERSION`, sha256 per arch),
unpacks it into `/opt/code-server` and leaves out what Kriya doesn't use: the release's own Node (the image's Node 24
runs it), GitHub Copilot's chat extension and agent runtime, `@vscode/copilot-api` (GitHub's proprietary terms) and
the Mermaid preview. About 194 MB stay of 714 MB. Kriya's own extension, `kriya-control` (`docker/vscode/kriya-control/`),
is copied into its built-in extensions. Extensions the user installs come from Open VSX only (`EXTENSIONS_GALLERY` in
`tools/vscode/start.sh`), never Microsoft's marketplace, into the home volume. Licences: THIRD_PARTY_LICENSES.md.

## Starting, stopping, the way in

- It is the built-in tool app `tools/vscode` (no MCP server). The first request for `/tools/vscode/app/` starts it
  (`server/apps.ts ensureApp`, as the session user, like every tool app): `node /opt/code-server --bind-addr
  127.0.0.1:$PORT --auth none --disable-proxy --disable-telemetry --disable-update-check …`, its settings, state and
  extensions in `~/.local/share/code-server` (`KRIYA_VSCODE_DATA`). It binds to loopback only; no port is published.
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
  other tool apps there; it can't reach the panel (another port, another origin). What it can do is what the session
  user can do already: VS Code's terminal and extensions run as that user.
- **The terminal runs in the command jail** (0.4.14 JAIL2) when the jail is on, like the assistant's own commands: every
  terminal profile is the jailed shell (`tools/vscode/enforce-settings.mjs`, on every start; the shells VS Code finds
  in /etc/shells are hidden, and so is any other profile in the settings), and so is the profile tasks and debug
  consoles run in. It writes the assistant's working folders, /shared and the file roots, never `master/` itself or
  Kriya's state; sign-ins, keys and the vault are hidden; the network is the jail's proxy (any website, so a terminal can't
  reach code-server's own port). `code_run` can't hand VS Code another shell (a profile, an executable, its arguments
  or environment) or open VS Code's settings or keybindings. Not jailed: code-server itself and its extensions (they
  need their own IPC sockets, which the jail refuses), and a program started under the debugger (`kriya.debug`,
  Run and Debug: only in a folder the user trusted in VS Code; the debugger talks to it over a socket the jail would
  refuse).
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
| `code_focus()` | VS Code in front again. |
| `code_run({command, args?})` | Any VS Code command in it (`vscode.commands.executeCommand`), checked against a denylist first; its result as JSON plus `now` (the active file:line, where the debugger stopped). VS Code in front (opened again when closed). |
| `code_state()` | What it shows: folders, the active editor (file, language, cursor, selection up to 4 KB), visible editors, tabs, a diff showing, the active file's diagnostics, the debug session (stopped at file:line), breakpoints, terminals. Not in front. |

Folders: only those the assistant can see (`server/vscode.ts roots`): the shared folder (`UPA_SHARED_DIR`,
`UPA_FILE_ROOTS`), the master's folder (drafts, notes), the micro apps (`/agent/tools`), canvas pages
(`/agent/canvas`), workers' folders and skills; never `/agent/state` or `/agent/.one`, also not through a link.

`base` in a git repository (the working tree, untracked files included, against):

- `auto` (default): `HEAD` when the folder has changes not committed yet, else `HEAD~1` (what the last commit changed);
- `HEAD`, `last-commit` (`HEAD~1`), `branch-point` (merge-base with origin's HEAD, `main` or `master`), `today` (the
  last commit before local midnight: everything changed today), or any commit, branch or tag;
- a repository with no commit yet, or only one: against the empty tree (everything is new).

A canvas page's version folder (`/agent/canvas/<item>/v<n>`, not a git repository) is compared with its previous
version (or `base: "v2"`). Any other folder without git: refused with a plain message (409), which the assistant
passes on.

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
last 45 s (a tab closed or reloaded leaves an older one behind). One no window took within the wait is cancelled,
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
